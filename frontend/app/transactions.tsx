import { Picker } from '@react-native-picker/picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, Animated, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Button } from '../src/components/Button';
import { RecurringCard } from '../src/components/RecurringCard';
import { Field } from '../src/components/Field';
import { Navigation } from '../src/components/Navigation';
import { Card, Header, Label, Muted, Screen } from '../src/components/Screen';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';
import { notifyAttention } from '../src/lib/notifications';
import type { AppState, Transaction } from '../src/lib/types';

const categories = ['Food', 'Transport', 'Housing', 'Study', 'Bills', 'Health', 'Other'];
const money = (value: number) => `RM${value.toFixed(2)}`;
const today = () => { const value = new Date(); return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`; };

type ReviewAction = 'normal' | 'one_off' | 'regular_bill' | 'change_category' | 'correct_details' | 'income' | 'duplicate' | 'snoozed';

function SwipeableTransaction({
  transaction,
  anomaly,
  onEdit,
  onDelete,
  onFeedback,
  reviewBusy,
}: {
  transaction: Transaction;
  anomaly?: AppState['anomalies'][number];
  onEdit: () => void;
  onDelete: () => void;
  onFeedback: (action: ReviewAction) => void;
  reviewBusy: boolean;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const openRef = useRef(false);
  const startOffset = useRef(0);
  const actionWidth = 148;
  const [reviewOpen, setReviewOpen] = useState(false);
  const needsReview = transaction.direction === 'expense' && (anomaly?.is_review || ['flagged', 'category_review'].includes(transaction.correction_state));

  function settle(open: boolean) {
    openRef.current = open;
    Animated.spring(translateX, { toValue: open ? -actionWidth : 0, useNativeDriver: true, tension: 80, friction: 10 }).start();
  }

  const responder = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 3 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 0.75,
    onPanResponderGrant: () => {
      translateX.stopAnimation((value) => { startOffset.current = value; });
    },
    onPanResponderMove: (_, gesture) => {
      const next = Math.max(-actionWidth, Math.min(0, startOffset.current + gesture.dx));
      translateX.setValue(next);
    },
    onPanResponderRelease: (_, gesture) => {
      const next = startOffset.current + gesture.dx;
      settle(next < -12 || gesture.vx < -0.15);
    },
    onPanResponderTerminate: () => settle(openRef.current),
  })).current;

  return <View style={styles.swipeShell}>
    <View style={styles.swipeActions}>
      <Pressable accessibilityRole="button" accessibilityLabel="Edit transaction" onPress={() => { settle(false); onEdit(); }} style={[styles.swipeAction, styles.editAction]}><Text style={styles.swipeActionText}>Edit</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Delete transaction" onPress={() => { settle(false); onDelete(); }} style={[styles.swipeAction, styles.deleteAction]}><Text style={styles.swipeActionText}>Delete</Text></Pressable>
    </View>
    <Animated.View {...responder.panHandlers} style={{ transform: [{ translateX }] }}>
      <Pressable onPress={() => { if (openRef.current) settle(false); }} style={styles.entryPanel}>
      <Card key={transaction.id} tone={needsReview ? 'gold' : 'default'}>
        <View style={styles.row}><View style={styles.flex}><Text style={styles.merchant}>{transaction.merchant || transaction.category}</Text><Muted>{new Date(transaction.occurred_at).toLocaleDateString()} · {transaction.category}{transaction.recurring ? ' · recurring' : ''}{transaction.correction_state === 'one_off' ? ' · one-off expense' : ''}{transaction.sync_status ? ' · saved on phone, waiting to sync' : ''}</Muted></View><Text style={[styles.amount, transaction.direction === 'income' && { color: colors.green }]}>{transaction.direction === 'income' ? '+' : '-'}{money(transaction.amount)}</Text></View>
        {needsReview ? <View style={styles.review}>
          <Muted>{anomaly?.is_review ? anomaly.reason : 'You previously marked this expense for review.'}</Muted>
          <Button variant="secondary" onPress={() => setReviewOpen((open) => !open)}>{reviewOpen ? 'Close review' : 'Review expense'}</Button>
          {reviewOpen ? <>
            <Label>What happened?</Label>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('normal')}>Expected expense</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('one_off')}>One-off expense</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('regular_bill')}>Regular bill</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('change_category')}>Wrong category</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('correct_details')}>Wrong amount, date or details</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('income')}>This was income</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('duplicate')}>Duplicate or mistaken entry</Button>
            <Button variant="quiet" disabled={reviewBusy} onPress={() => onFeedback('snoozed')}>Review in 7 days</Button>
          </> : null}
        </View> : null}
      </Card>
      </Pressable>
    </Animated.View>
  </View>;
}

export default function Transactions() {
  const [state, setState] = useState<AppState | null>(null);
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('Food');
  const [entryDate, setEntryDate] = useState(today());
  const [income, setIncome] = useState(false);
  const [recurring, setRecurring] = useState(false);
  const [oneOff, setOneOff] = useState(false);
  const [reviewEdit, setReviewEdit] = useState<'change_category' | 'correct_details' | 'income' | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const reviewPending = useRef(false);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const saveBusy = useRef(false);

  async function load() {
    try {
      setState(await api.state());
    } catch (e) {
      Alert.alert('Could not load transactions', e instanceof Error ? e.message : 'Start the backend and try again.');
    }
  }

  useEffect(() => { void (async () => { const cached = await api.cachedState(); if (cached) setState(cached); await load(); })(); }, []);

  function resetForm() {
    setAmount('');
    setMerchant('');
    setCategory('Food');
    setEntryDate(today());
    setIncome(false);
    setRecurring(false);
    setOneOff(false);
    setReviewEdit(null);
    setEditing(null);
    setShowForm(false);
  }

  function openEdit(transaction: Transaction, reason: typeof reviewEdit = null) {
    setEditing(transaction);
    setAmount(String(transaction.amount));
    setMerchant(transaction.merchant);
    setCategory(transaction.category);
    setEntryDate(transaction.occurred_at.slice(0, 10));
    setIncome(reason === 'income' || transaction.direction === 'income');
    setRecurring(reason !== 'income' && transaction.recurring);
    setOneOff(reason !== 'income' && transaction.correction_state === 'one_off');
    setReviewEdit(reason);
    setShowForm(true);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  async function save() {
    if (saveBusy.current) return;
    const numeric = Number(amount);
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || !numeric || numeric <= 0 || numeric > 1_000_000_000) return Alert.alert('Enter an amount', 'Use an amount greater than zero with up to two decimal places.');
    const dateCheck = new Date(`${entryDate}T12:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate) || Number.isNaN(dateCheck.getTime()) || dateCheck.toISOString().slice(0, 10) !== entryDate) {
      return Alert.alert('Enter a valid date', 'Use the format YYYY-MM-DD, for example 2026-10-09.');
    }
    saveBusy.current = true;
    setBusy(true);
    try {
      const payload = { occurred_at: `${entryDate}T12:00:00.000Z`, amount: numeric, direction: income ? 'income' : 'expense', merchant, category, recurring, one_off: oneOff && !income };
      const saved = editing ? await api.updateTransaction(editing.id, { ...payload, resolve_review: Boolean(reviewEdit) }) : await api.createTransaction(payload);
      const next = await api.state();
      setState(next);
      resetForm();
      const anomaly = next.anomalies.find((x) => x.transaction_id === saved.id && x.is_review);
      if (anomaly && next.settings.notifications_enabled && next.budget) {
        const periodKey = `${next.budget.id}:${next.budget.period_start}`;
        const countKey = `spendwise.attention_count:${periodKey}`;
        const notificationCount = Number(await AsyncStorage.getItem(countKey) ?? '0');
        if (notificationCount < Math.max(0, next.settings.notification_limit)) {
          const sent = await notifyAttention('Review a recent transaction', anomaly.reason);
          if (sent) await AsyncStorage.setItem(countKey, String(notificationCount + 1));
        }
      }
    } catch (e) {
      Alert.alert(editing ? 'Could not update transaction' : 'Could not save transaction', e instanceof Error ? e.message : 'Try again.');
    } finally {
      saveBusy.current = false;
      setBusy(false);
    }
  }

  function remove(transaction: Transaction) {
    Alert.alert('Delete transaction?', `Remove ${money(transaction.amount)} from ${transaction.merchant || transaction.category}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteTransaction(transaction.id);
            await load();
          } catch (e) {
            Alert.alert('Could not delete transaction', e instanceof Error ? e.message : 'Try again.');
          }
        },
      },
    ]);
  }

  async function feedback(t: Transaction, action: ReviewAction) {
    if (reviewPending.current) return;
    if (action === 'change_category' || action === 'correct_details' || action === 'income') {
      openEdit(t, action);
      return;
    }
    if (action === 'duplicate') {
      remove(t);
      return;
    }
    reviewPending.current = true;
    setReviewBusy(true);
    try {
      // One-offs and regular bills have opposite recurrence settings.
      if (action === 'one_off') {
        await api.updateTransaction(t.id, t.recurring ? { one_off: true, recurring: false } : { one_off: true });
      } else if (action === 'regular_bill') {
        await api.updateTransaction(t.id, { recurring: true, one_off: false, resolve_review: true });
      } else {
        await api.feedback({ item_type: 'anomaly', item_id: String(t.id), action });
      }
      await load();
      if (action === 'one_off') {
        const scheduleNote = t.capture_source === 'recurring' ? ' Manage the payment schedule separately in Entries.' : '';
        Alert.alert('Marked as one-off', `This still counts as actual spending. It is left out when Spendwise estimates future spending.${scheduleNote}`);
      } else if (action === 'regular_bill') {
        Alert.alert('Marked as a regular bill', 'Spendwise includes this expense when it estimates future spending. Set up a payment reminder separately in Entries.');
      }
    } catch (error) {
      Alert.alert('Could not save review', error instanceof Error ? error.message : 'Connect and try again.');
    } finally {
      reviewPending.current = false;
      setReviewBusy(false);
    }
  }

  if (!state) return <Screen><Header title="Transactions" subtitle="Loading your manually entered spending…" /></Screen>;
  const anomalyMap = new Map(state.anomalies.map((x) => [x.transaction_id, x]));

  return <><Screen scrollRef={scrollRef}>
    <Header eyebrow={`${state.transactions.length} entries`} title="Your transactions" subtitle="Add entries manually. Swipe an entry left to edit or delete it." />
    {!showForm ? <Button onPress={() => { setEditing(null); setEntryDate(today()); setShowForm(true); }}>＋ Add transaction</Button> : <Card tone="blue">
      <Label>{editing ? 'Edit transaction' : 'New transaction'}</Label>
      {reviewEdit ? <Muted>{reviewEdit === 'change_category' ? 'Choose the correct category and save the entry.' : reviewEdit === 'income' ? 'Check the details and save to record this as money received.' : 'Correct the transaction details and save the entry.'}</Muted> : null}
      <Field label="Amount (RM)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="Date (YYYY-MM-DD)" value={entryDate} onChangeText={setEntryDate} placeholder="2026-10-09" autoCapitalize="none" />
      <Field label="Merchant description (optional)" value={merchant} onChangeText={setMerchant} placeholder="Campus cafe" />
      <Label>Category</Label>
      <View style={styles.picker}><Picker accessibilityLabel="Category" style={Platform.OS === 'web' ? styles.webPicker : undefined} selectedValue={category} onValueChange={setCategory}>{categories.map((x) => <Picker.Item key={x} label={x} value={x} />)}</Picker></View>
      <View style={styles.row}><View style={styles.flex}><Label>Income</Label><Muted>Turn on only for money received.</Muted></View><Switch value={income} onValueChange={(enabled) => { setIncome(enabled); if (enabled) setOneOff(false); }} trackColor={{ true: colors.green }} /></View>
      <View style={styles.row}><View style={styles.flex}><Label>Recurring commitment</Label><Muted>Mark rent, bills, or subscriptions you expect again.</Muted></View><Switch value={recurring} onValueChange={(enabled) => { setRecurring(enabled); if (enabled) setOneOff(false); }} trackColor={{ true: colors.blue }} /></View>
      {!income ? <View style={styles.row}><View style={styles.flex}><Label>One-off expense</Label><Muted>Optional for unusual purchases such as a repair. The cost counts toward your budget without raising future spending estimates.</Muted></View><Switch accessibilityLabel="One-off expense" value={oneOff} onValueChange={(enabled) => { setOneOff(enabled); if (enabled) setRecurring(false); }} trackColor={{ true: colors.blue }} /></View> : null}
      <View style={styles.actions}><Button onPress={save} disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Save entry'}</Button><Button variant="quiet" onPress={resetForm}>Cancel</Button></View>
    </Card>}
    <RecurringCard onChanged={load} timezone={state.settings.timezone} />
    {state.transactions.map((t) => <SwipeableTransaction key={t.id} transaction={t} anomaly={anomalyMap.get(t.id)} onEdit={() => openEdit(t)} onDelete={() => remove(t)} onFeedback={(action) => feedback(t, action)} reviewBusy={reviewBusy} />)}
  </Screen><Navigation /></>;
}

const styles = StyleSheet.create({
  picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden' },
  webPicker: { minHeight: 48, width: '100%', paddingHorizontal: 12, borderWidth: 0, backgroundColor: colors.card },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1, gap: 3 },
  actions: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  swipeShell: { borderRadius: 20, overflow: 'hidden', position: 'relative' },
  entryPanel: { width: '100%' },
  swipeActions: { position: 'absolute', right: 0, top: 0, bottom: 0, width: 148, flexDirection: 'row' },
  swipeAction: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  editAction: { backgroundColor: colors.blue },
  deleteAction: { backgroundColor: colors.redDark },
  swipeActionText: { color: colors.card, fontWeight: '900', fontSize: 13 },
  merchant: { color: colors.navy, fontSize: 16, fontWeight: '800' },
  amount: { color: colors.red, fontSize: 16, fontWeight: '900' },
  review: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm, marginTop: spacing.sm, gap: spacing.sm },
});
