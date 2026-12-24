import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../src/components/Button';
import { Field } from '../src/components/Field';
import { Card, Label, Muted, Screen } from '../src/components/Screen';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';

export default function Auth() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit() {
    setError('');
    if (!email.trim() || !password) return setError('Enter your email and password.');
    if (mode === 'register' && (!name.trim() || password.length < 8)) return setError('Create a name and use a password with at least 8 characters.');
    setBusy(true);
    try {
      const session = mode === 'register' ? await api.register({ display_name: name.trim(), email, password }) : await api.login({ email, password });
      router.replace(session.needs_onboarding ? '/onboarding' : '/dashboard');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete authentication.'); }
    finally { setBusy(false); }
  }
  async function demo() { setBusy(true); setError(''); try { const session = await api.demoLogin(); router.replace(session.needs_onboarding ? '/onboarding' : '/dashboard'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not open the demo.'); } finally { setBusy(false); } }
  return <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><Screen><View style={styles.brand}><Image source={require('../assets/spendwise-logo.png')} style={styles.logo} resizeMode="contain" /><Text style={styles.title}>Spendwise</Text><Muted>Build a calmer money habit.</Muted></View><View style={styles.switcher}><Pressable onPress={() => setMode('login')} style={[styles.switch, mode === 'login' && styles.switchActive]}><Text style={[styles.switchText, mode === 'login' && styles.switchTextActive]}>Log in</Text></Pressable><Pressable onPress={() => setMode('register')} style={[styles.switch, mode === 'register' && styles.switchActive]}><Text style={[styles.switchText, mode === 'register' && styles.switchTextActive]}>Create account</Text></Pressable></View><Card><Label>{mode === 'login' ? 'Welcome back' : 'Start your money journey'}</Label>{mode === 'register' ? <Field label="Your name" value={name} onChangeText={setName} placeholder="Roshan" /> : null}<Field label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none" /><Field label="Password" value={password} onChangeText={setPassword} placeholder="At least 8 characters" secureTextEntry autoCapitalize="none" /><Button onPress={submit} disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</Button>{error ? <Text style={styles.error}>{error}</Text> : null}</Card><Button variant="secondary" onPress={demo} disabled={busy}>Continue as demo user</Button><Text style={styles.note}>The demo account contains synthetic records for exploring the app.</Text></Screen></KeyboardAvoidingView>;
}

const styles = StyleSheet.create({ keyboard: { flex: 1 }, brand: { alignItems: 'center', marginBottom: spacing.sm }, logo: { width: 88, height: 88 }, title: { color: colors.navy, fontSize: 28, fontWeight: '900', marginTop: spacing.xs }, switcher: { flexDirection: 'row', backgroundColor: colors.card, padding: 4, borderRadius: 16, borderWidth: 1, borderColor: colors.border }, switch: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: 12 }, switchActive: { backgroundColor: colors.paleBlue }, switchText: { color: colors.muted, fontWeight: '800' }, switchTextActive: { color: colors.blue }, error: { color: colors.redDark, fontWeight: '700', lineHeight: 20 }, note: { color: colors.muted, fontSize: 12, textAlign: 'center', marginHorizontal: spacing.lg } });
