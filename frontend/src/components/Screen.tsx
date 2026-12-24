import type { ComponentRef, PropsWithChildren, Ref } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, spacing } from '../constants/theme';

export function Screen({ children, scroll = true, scrollRef }: PropsWithChildren<{ scroll?: boolean; scrollRef?: Ref<ComponentRef<typeof ScrollView>> }>) {
  const content = <View style={styles.content}>{children}</View>;
  return <SafeAreaView style={styles.safe}>{scroll ? <ScrollView ref={scrollRef} contentContainerStyle={styles.scroll}>{content}</ScrollView> : content}</SafeAreaView>;
}

export function Header({ eyebrow, title, subtitle }: { eyebrow?: string; title: string; subtitle?: string }) {
  return <View style={styles.header}>{eyebrow ? <Text style={styles.eyebrow}>{eyebrow.toUpperCase()}</Text> : null}<Text style={styles.title}>{title}</Text>{subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}</View>;
}

export function Card({ children, tone = 'default' }: PropsWithChildren<{ tone?: 'default' | 'blue' | 'green' | 'gold' | 'red' }>) {
  return <View style={[styles.card, tone !== 'default' && { backgroundColor: { blue: colors.paleBlue, green: colors.greenSoft, gold: colors.goldSoft, red: colors.redSoft }[tone] }]}>{children}</View>;
}

export function Label({ children }: PropsWithChildren) { return <Text style={styles.label}>{children}</Text>; }
export function Muted({ children }: PropsWithChildren) { return <Text style={styles.muted}>{children}</Text>; }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, scroll: { paddingBottom: spacing.xl }, content: { padding: spacing.md, gap: spacing.md },
  header: { gap: spacing.xs, marginBottom: spacing.sm }, eyebrow: { color: colors.blue, fontSize: 12, fontWeight: '700', letterSpacing: 1 }, title: { color: colors.navy, fontSize: 30, fontWeight: '800' }, subtitle: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  card: { backgroundColor: colors.card, borderRadius: 20, padding: spacing.md, borderWidth: 1, borderColor: colors.border, gap: spacing.sm, shadowColor: colors.navy, shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 }, label: { color: colors.navy, fontSize: 15, fontWeight: '700' }, muted: { color: colors.muted, fontSize: 13, lineHeight: 20 },
});
