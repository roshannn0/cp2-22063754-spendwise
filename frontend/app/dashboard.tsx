import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../src/components/Button';
import { QuickEntryCard } from '../src/components/QuickEntryCard';
import { Navigation } from '../src/components/Navigation';
import { Card, Header, Label, Muted, Screen } from '../src/components/Screen';
import { TrajectoryChart } from '../src/components/TrajectoryChart';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';
import { notifyAttention } from '../src/lib/notifications';
import type { AppState } from '../src/lib/types';

function money(value: number | null | undefined) { return value == null ? '—' : `RM${value.toFixed(2)}`; }

export default function Dashboard() {
  const router = useRouter();
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  async function load() { try { setError(''); setState(await api.state()); setPendingCount((await api.pendingCount()) + (await api.pendingReviewCount())); } catch (e) { setError(e instanceof Error ? e.message : 'Could not connect to the backend.'); } }
  useEffect(() => {
    void (async () => { const cached = await api.cachedState(); if (cached) { setState(cached); setPendingCount((await api.pendingCount()) + (await api.pendingReviewCount())); } await load(); })();
  }, []);
  useEffect(() => {
    let cancelled = false;
    async function notifyOncePerBudgetPeriod() {
      if (!state?.budget || !state.forecast) return;
      const periodKey = `${state.budget.id}:${state.budget.period_start}`;
      const notificationKey = `spendwise.forecast_attention:${periodKey}`;
      const countKey = `spendwise.attention_count:${periodKey}`;
      if (state.forecast.budget_status !== 'likely_exceeded') {
        await AsyncStorage.removeItem(notificationKey);
        return;
      }
      if (!state.settings.notifications_enabled || cancelled) return;
      const notificationLimit = Math.max(0, state.settings.notification_limit);
      const notificationCount = Number(await AsyncStorage.getItem(countKey) ?? '0');
      if (notificationCount >= notificationLimit) return;
      const alreadyNotified = await AsyncStorage.getItem(notificationKey);
      if (alreadyNotified || cancelled) return;
      const sent = await notifyAttention('Spendwise needs your attention', `Your forecast may exceed the ${state.budget.cadence === 'weekly' ? 'weekly' : 'monthly'} budget. Open the app to review the evidence.`);
      if (sent) {
        await AsyncStorage.setItem(notificationKey, 'shown');
        await AsyncStorage.setItem(countKey, String(notificationCount + 1));
      }
    }
    void notifyOncePerBudgetPeriod().catch((notificationError) => {
      if (!cancelled) console.warn('Could not schedule forecast attention notification.', notificationError);
    });
    return () => { cancelled = true; };
  }, [state]);
  async function respondToRecommendation(action: 'accepted' | 'snoozed') {
    if (!state?.recommendation) return;
    try {
      await api.feedback({ item_type: 'recommendation', item_id: state.recommendation.id, action });
      if (action === 'accepted') {
        Alert.alert('Review recorded', 'Your response was saved. Open Insights to review the category evidence.', [
          { text: 'Open insights', onPress: () => router.push('/insights') },
          { text: 'Close', style: 'cancel' },
        ]);
      } else {
        Alert.alert('Suggestion snoozed', 'Similar attention is snoozed for 7 days.');
      }
    } catch (e) {
      Alert.alert('Could not save response', e instanceof Error ? e.message : 'Try again.');
    }
  }
  if (error) return <><Screen><Header title="Spendwise" subtitle="The mobile app could not reach the local API." /><Card tone="red"><Label>Connection problem</Label><Muted>{error}</Muted><Button onPress={load}>Try again</Button></Card><Card><Muted>Start the backend with docker compose up --build, then reload this screen. If you are using a physical phone, set the API URL to your computer's LAN IP.</Muted></Card></Screen><Navigation /></>;
  if (!state) return <Screen><Header title="Loading your budget…" /></Screen>;
  const f = state.forecast;
  const statusTone = f?.budget_status === 'likely_exceeded' ? 'red' : f?.budget_status === 'near_limit' ? 'gold' : 'green';
  const statusText = f?.budget_status === 'likely_exceeded' ? 'Likely above budget' : f?.budget_status === 'near_limit' ? 'Near your limit' : 'On track';
  const historyLabel = f ? (f.forecast_status === 'trained' ? 'Based on your spending history' : 'Estimate based on spending pace') : 'Forecast unavailable';
  const budgetLabel = state.budget?.cadence === 'weekly' ? 'Weekly budget' : 'Monthly budget';
  return <><Screen><Header eyebrow={`Good to see you, ${state.settings.display_name}`} title="Your budget, with context" subtitle={state.budget ? `${state.budget.period_start} to ${state.budget.period_end}` : 'Create a budget to begin'} /><Card tone={statusTone}><View style={styles.row}><View style={styles.flex}><Text style={styles.overline}>END-OF-PERIOD FORECAST</Text><Text style={styles.big}>{money(f?.predicted_end_of_month)}</Text><Muted>{budgetLabel} {money(f?.budget_limit)}</Muted></View><Text style={styles.status}>{statusText}</Text></View>{f?.budget_difference != null ? <Text style={styles.difference}>{f.budget_difference >= 0 ? `${money(f.budget_difference)} above the budget` : `${money(Math.abs(f.budget_difference))} under the budget`}</Text> : null}<View style={styles.divider} /><View style={styles.row}><Muted>{historyLabel}</Muted><Muted>{f?.transaction_count ?? 0} expenses recorded</Muted></View></Card>{pendingCount > 0 ? <Card tone="gold"><Label>{pendingCount} saved item{pendingCount === 1 ? '' : 's'} waiting to sync</Label><Muted>Saved on this phone. The last server forecast does not include unsynced entries. Review any item marked for attention before retrying.</Muted><Button variant="secondary" onPress={async () => { const result = await api.syncPending(); await load(); Alert.alert('Sync complete', String(result.synced) + ' synced · ' + String(result.remaining) + ' still waiting.'); }}>Retry sync</Button></Card> : null}<QuickEntryCard onSaved={load} /><Card><View style={styles.row}><View style={styles.flex}><Label>Weekly catch-up</Label><Muted>Review this week’s records and add forgotten expenses.</Muted></View><Button variant="secondary" onPress={() => router.push('/catch-up' as never)}>Review week</Button></View></Card><Card><Label>Spending trajectory</Label><Muted>See where your active budget period is heading, then switch between recorded and projected spending.</Muted><TrajectoryChart points={state.trajectory} /></Card><Card tone="blue"><View style={styles.row}><View style={styles.flex}><Text style={styles.overline}>MONEY HABIT</Text><Text style={styles.points}>{state.gamification.points} points</Text><Muted>Level {state.gamification.level} · {state.gamification.streak_days} consecutive expense {state.gamification.streak_days === 1 ? 'day' : 'days'}</Muted></View><Text style={styles.missionCount}>{state.gamification.completed_missions}/{state.gamification.missions.length} missions</Text></View>{state.gamification.missions.map((mission) => <View key={mission.id} style={styles.mission}><View style={styles.flex}><Text style={styles.missionTitle}>{mission.complete ? '✓ ' : ''}{mission.title}</Text><Muted>{mission.detail}</Muted></View><Text style={mission.complete ? styles.complete : styles.progress}>{mission.progress}/{mission.target}</Text></View>)}</Card>{state.recommendation ? <Card tone={state.recommendation.severity === 'high' ? 'gold' : 'blue'}><View style={styles.row}><Label>Optional review</Label>{state.recommendation.category ? <Text style={styles.badge}>{state.recommendation.category}</Text> : null}</View>
      <Text style={styles.message}>{state.recommendation.message}</Text>
      <Label>Why Spendwise suggests this</Label>
      <Muted>{state.recommendation.rationale.join(' ')}</Muted><View style={styles.actions}><Button variant="secondary" onPress={() => respondToRecommendation('accepted')}>Review area</Button><Button variant="quiet" onPress={() => respondToRecommendation('snoozed')}>Snooze</Button></View></Card> : <Card tone="green"><Label>No reduction suggestion right now</Label><Muted>Spendwise has no spending area to suggest for review right now.</Muted></Card>}<Card><View style={styles.row}><Label>Why this forecast?</Label><Pressable onPress={() => router.push('/insights')}><Text style={styles.link}>See details</Text></Pressable></View><Muted>{f?.explanation ?? 'More active-budget history is needed before a forecast can be shown.'}</Muted>{f?.evidence.map((item) => <View key={item.label} style={styles.evidence}><View style={styles.flex}><Text style={styles.evidenceLabel}>{item.label}</Text><Muted>{item.detail}</Muted></View><Text style={styles.evidenceValue}>{item.value}</Text></View>)}</Card>{state.anomalies.some((x) => x.is_review) ? <Card tone="gold"><Label>Review signal available</Label><Muted>{state.anomalies.filter((x) => x.is_review).length} transaction(s) differ from your recent pattern. This is not a fraud decision.</Muted><Button variant="secondary" onPress={() => router.push('/transactions')}>Review transactions</Button></Card> : null}<Button onPress={() => router.push('/transactions')}>＋ Log a transaction</Button></Screen><Navigation /></>;
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }, flex: { flex: 1 }, overline: { fontSize: 11, letterSpacing: 1, fontWeight: '800', color: colors.muted }, big: { fontSize: 34, fontWeight: '900', color: colors.navy, marginVertical: 3 }, points: { fontSize: 24, fontWeight: '900', color: colors.navy, marginVertical: 3 }, status: { fontSize: 13, fontWeight: '800', color: colors.navy }, difference: { color: colors.ink, fontSize: 15, fontWeight: '700', marginTop: spacing.sm }, divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing.sm }, actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm }, badge: { color: colors.blue, backgroundColor: colors.card, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 10, fontSize: 12, fontWeight: '800' }, message: { color: colors.navy, fontSize: 17, lineHeight: 24, fontWeight: '800' }, link: { color: colors.blue, fontWeight: '800' }, evidence: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm, marginTop: spacing.sm, flexDirection: 'row', gap: spacing.sm }, evidenceLabel: { color: colors.navy, fontWeight: '700' }, evidenceValue: { color: colors.navy, fontWeight: '900' }, missionCount: { color: colors.blue, fontWeight: '900' }, mission: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.blueSoft, paddingTop: spacing.sm, marginTop: spacing.sm }, missionTitle: { color: colors.navy, fontWeight: '800' }, progress: { color: colors.blue, fontWeight: '900' }, complete: { color: colors.teal, fontWeight: '900' } });
