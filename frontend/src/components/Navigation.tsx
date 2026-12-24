import { Pressable, StyleSheet, Text, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { colors } from '../constants/theme';

const links = [
  { path: '/dashboard', label: 'Home', icon: '⌂' },
  { path: '/transactions', label: 'Entries', icon: '＋' },
  { path: '/insights', label: 'Insights', icon: '◒' },
  { path: '/settings', label: 'Settings', icon: '⚙' },
];

export function Navigation() {
  const router = useRouter();
  const pathname = usePathname();
  return <View style={styles.bar}>{links.map((link) => { const active = pathname === link.path; return <Pressable key={link.path} accessibilityRole="button" onPress={() => router.replace(link.path as never)} style={[styles.item, active && styles.activeItem]}><Text style={[styles.icon, active && styles.active]}>{link.icon}</Text><Text style={[styles.label, active && styles.activeLabel]}>{link.label}</Text></Pressable>; })}</View>;
}

const styles = StyleSheet.create({ bar: { flexDirection: 'row', backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 8, paddingHorizontal: 6 }, item: { flex: 1, alignItems: 'center', gap: 2, padding: 5, borderRadius: 14 }, activeItem: { backgroundColor: colors.paleBlue }, icon: { color: colors.muted, fontSize: 22 }, label: { color: colors.muted, fontSize: 11, fontWeight: '700' }, active: { color: colors.blue }, activeLabel: { color: colors.navy } });
