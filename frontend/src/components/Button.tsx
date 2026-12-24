import type { PropsWithChildren } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { colors, spacing } from '../constants/theme';

export function Button({ children, onPress, variant = 'primary', disabled = false }: PropsWithChildren<{ onPress: () => void; variant?: 'primary' | 'secondary' | 'quiet' | 'danger'; disabled?: boolean }>) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.base, styles[variant], pressed && styles.pressed, disabled && styles.disabled]}><Text style={[styles.text, variant === 'secondary' || variant === 'quiet' ? styles.darkText : null]}>{children}</Text></Pressable>;
}

const styles = StyleSheet.create({
  base: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, borderWidth: 1 },
  primary: { backgroundColor: colors.blue, borderColor: colors.blue }, secondary: { backgroundColor: colors.paleBlue, borderColor: colors.blue }, quiet: { backgroundColor: colors.card, borderColor: colors.border }, danger: { backgroundColor: colors.redDark, borderColor: colors.redDark },
  text: { color: colors.card, fontSize: 15, fontWeight: '800' }, darkText: { color: colors.navy }, pressed: { opacity: 0.75 }, disabled: { opacity: 0.45 },
});
