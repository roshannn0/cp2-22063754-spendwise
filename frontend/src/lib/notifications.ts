import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
});

type PermissionResult = { granted?: boolean; status?: string };
const catchUpNotificationKey = 'spendwise.catch_up_notification_id';

function permissionWasGranted(result: PermissionResult) {
  return result.granted ?? result.status === 'granted';
}

export async function prepareNotifications() {
  if (!Device.isDevice) return false;
  const current = await Notifications.getPermissionsAsync() as unknown as PermissionResult;
  let allowed = permissionWasGranted(current);
  if (!allowed) {
    const requested = await Notifications.requestPermissionsAsync() as unknown as PermissionResult;
    allowed = permissionWasGranted(requested);
  }
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('budget-attention', { name: 'Budget attention', importance: Notifications.AndroidImportance.DEFAULT });
  }
  return allowed;
}

export async function notifyAttention(title: string, body: string): Promise<boolean> {
  const allowed = await prepareNotifications();
  if (!allowed) return false;
  await Notifications.scheduleNotificationAsync({ content: { title, body, color: '#3965FA', data: { screen: 'dashboard' }, ...(Platform.OS === 'android' ? { channelId: 'budget-attention' } : {}) }, trigger: null });
  return true;
}

export async function scheduleCatchUpReminder(options: {
  enabled: boolean;
  notificationsEnabled: boolean;
  weekday: number;
  hour: number;
  minute: number;
  timezone: string;
  reviewedThisWeek: boolean;
}): Promise<boolean> {
  // Cancel the old reminder before replacing it or turning reminders off.
  const previous = await AsyncStorage.getItem(catchUpNotificationKey);
  if (previous) await Notifications.cancelScheduledNotificationAsync(previous).catch(() => undefined);
  await AsyncStorage.removeItem(catchUpNotificationKey);
  if (!options.enabled || !options.notificationsEnabled) return false;
  if (!(await prepareNotifications())) return false;

  const now = new Date();
  const nowParts = zonedParts(now, options.timezone);
  const weekday = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day)).getUTCDay();
  const mondayIndex = (weekday + 6) % 7;
  let daysUntil = (options.weekday - mondayIndex + 7) % 7;
  let calendarDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + daysUntil));
  let target = localTimeInZone(calendarDate.getUTCFullYear(), calendarDate.getUTCMonth() + 1, calendarDate.getUTCDate(), options.hour, options.minute, options.timezone);
  if (options.reviewedThisWeek || target <= now) {
    calendarDate = new Date(Date.UTC(calendarDate.getUTCFullYear(), calendarDate.getUTCMonth(), calendarDate.getUTCDate() + 7));
    target = localTimeInZone(calendarDate.getUTCFullYear(), calendarDate.getUTCMonth() + 1, calendarDate.getUTCDate(), options.hour, options.minute, options.timezone);
  }

  const identifier = await Notifications.scheduleNotificationAsync({
    content: {
      title: 'A gentle Spendwise check-in',
      body: 'Review this week’s spending records when you have a moment.',
      data: { screen: 'catch-up' },
      color: '#3965FA',
      ...(Platform.OS === 'android' ? { channelId: 'budget-attention' } : {}),
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: target, ...(Platform.OS === 'android' ? { channelId: 'budget-attention' } : {}) },
  });
  await AsyncStorage.setItem(catchUpNotificationKey, identifier);
  return true;
}

function zonedParts(value: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(value);
  const get = (kind: string) => Number(parts.find((part) => part.type === kind)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

export function mondayStartInTimezone(timezone: string): string {
  const now = zonedParts(new Date(), timezone);
  const date = new Date(Date.UTC(now.year, now.month - 1, now.day));
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function localTimeInZone(year: number, month: number, day: number, hour: number, minute: number, timezone: string): Date {
  const desiredUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = desiredUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const local = zonedParts(new Date(candidate), timezone);
    const representedUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    candidate += desiredUtc - representedUtc;
  }
  return new Date(candidate);
}
