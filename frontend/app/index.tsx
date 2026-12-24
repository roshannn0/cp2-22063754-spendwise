import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';

export default function Index() {
  const router = useRouter();
  useEffect(() => {
    let mounted = true;
    const openApp = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      if (!mounted) return;
      const token = await api.getToken();
      if (!token) return router.replace('/auth');
      try {
        const session = await api.me();
        router.replace(session.needs_onboarding ? '/onboarding' : '/dashboard');
      } catch {
        await api.clearToken();
        router.replace('/auth');
      }
    };
    openApp();
    return () => { mounted = false; };
  }, [router]);
  return <View style={styles.screen}><Image source={require('../assets/spendwise-logo.png')} style={styles.logo} resizeMode="contain" /><Text style={styles.wordmark}>Spendwise</Text><Text style={styles.tagline}>Your budget, with context.</Text><ActivityIndicator color={colors.blue} style={styles.spinner} /></View>;
}

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center', padding: spacing.xl }, logo: { width: 150, height: 150 }, wordmark: { color: colors.card, fontSize: 36, fontWeight: '900', marginTop: spacing.md }, tagline: { color: colors.blueSoft, fontSize: 15, marginTop: spacing.xs }, spinner: { marginTop: spacing.xl } });
