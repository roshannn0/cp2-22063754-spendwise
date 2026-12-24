import type { PropsWithChildren } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, spacing } from '../constants/theme';

export function Field({ label, value, onChangeText, placeholder, keyboardType = 'default', secureTextEntry = false, autoCapitalize = 'sentences' }: { label: string; value: string; onChangeText: (text: string) => void; placeholder?: string; keyboardType?: 'default' | 'decimal-pad' | 'numeric' | 'email-address'; secureTextEntry?: boolean; autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters' }) {
  return <View style={styles.wrap}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} keyboardType={keyboardType} secureTextEntry={secureTextEntry} autoCapitalize={autoCapitalize} style={styles.input} /></View>;
}

export function Divider({ children }: PropsWithChildren) { return <View style={styles.divider}><Text style={styles.dividerText}>{children}</Text></View>; }

const styles = StyleSheet.create({ wrap: { gap: 6 }, label: { color: colors.navy, fontSize: 14, fontWeight: '700' }, input: { minHeight: 48, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: spacing.sm, fontSize: 16, color: colors.ink }, divider: { flexDirection: 'row', alignItems: 'center', gap: 8 }, dividerText: { color: colors.muted, fontSize: 12, fontWeight: '700' } });
