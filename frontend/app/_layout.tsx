import { Stack, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { api } from '../src/lib/api';
import { mondayStartInTimezone, scheduleCatchUpReminder } from '../src/lib/notifications';
import * as Notifications from 'expo-notifications';

export default function RootLayout() {
  const router = useRouter();
  useEffect(() => {
    async function refreshReminder() {
      try {
        if (!(await api.getToken())) return;
        const state = await api.state();
        const timezone = state.settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Asia/Kuala_Lumpur';
        const weekStart = mondayStartInTimezone(timezone);
        const week = await api.getCatchUp(weekStart);
        const review = week.review;
        const reviewed = Boolean(review && !review.needs_reconfirm && (review.status === 'complete' || review.status === 'no_spending'));
        await scheduleCatchUpReminder({
          enabled: state.settings.catch_up_reminder_enabled ?? false,
          notificationsEnabled: state.settings.notifications_enabled,
          weekday: state.settings.catch_up_reminder_day ?? 6,
          hour: state.settings.catch_up_reminder_hour ?? 18,
          minute: state.settings.catch_up_reminder_minute ?? 0,
          timezone,
          reviewedThisWeek: reviewed,
        });
      } catch {}
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') { void api.syncPending(); void refreshReminder(); }
    });
    const response = Notifications.addNotificationResponseReceivedListener((event) => {
      if (event.notification.request.content.data?.screen === 'catch-up') router.push('/catch-up' as never);
    });
    void refreshReminder();
    return () => { subscription.remove(); response.remove(); };
  }, [router]);
  return <SafeAreaProvider><Stack screenOptions={{ headerShown: false, animation: 'fade' }} /></SafeAreaProvider>;
}

