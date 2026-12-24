import { Picker } from '@react-native-picker/picker';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { api } from '../lib/api';
import { Button } from './Button';
import { Field } from './Field';
import { Card, Label, Muted } from './Screen';
import { colors, spacing } from '../constants/theme';

type Favorite = { id: number; name: string; amount: number | null; category: string; merchant: string; direction: string; sort_order: number };
const categories = ['Food', 'Transport', 'Housing', 'Study', 'Bills', 'Health', 'Other'];
function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function suggestedCategory(merchant: string): string | null {
  const value = merchant.toLowerCase();
  if (/cafe|food|restaurant|grocery|market/.test(value)) return 'Food';
  if (/bus|train|grab|taxi|transit/.test(value)) return 'Transport';
  if (/rent|hostel|accommodation/.test(value)) return 'Housing';
  if (/book|print|campus|stationery/.test(value)) return 'Study';
  if (/electric|water|phone|internet|utility/.test(value)) return 'Bills';
  if (/clinic|pharmacy|medical/.test(value)) return 'Health';
  return null;
}

export function QuickEntryCard({ onSaved }: { onSaved: () => Promise<void> }) {
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [recentCategories, setRecentCategories] = useState<string[]>([]);
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('Food');
  const [entryDate, setEntryDate] = useState(localDate());
  const [direction, setDirection] = useState<'expense' | 'income'>('expense');
  const [favoriteName, setFavoriteName] = useState('');
  const [editingFavorite, setEditingFavorite] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  async function loadFavorites() {
    const [favoriteResult, stateResult] = await Promise.allSettled([api.favorites(), api.state()]);
    if (favoriteResult.status === 'fulfilled') setFavorites(favoriteResult.value.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)));
    else setFavorites([]);
    if (stateResult.status === 'fulfilled') setRecentCategories([...new Set(stateResult.value.transactions.map((item) => item.category))].slice(0, 5));
  }
  useEffect(() => { void (async () => { setFavorites(await api.cachedFavorites()); await loadFavorites(); })(); }, []);

  function chooseFavorite(item: Favorite) {
    setEditingFavorite(item.id);
    setFavoriteName(item.name);
    if (item.amount != null) setAmount(String(item.amount));
    setMerchant(item.merchant);
    setCategory(item.category);
    setDirection(item.direction === 'income' ? 'income' : 'expense');
    setEntryDate(localDate());
    setEditingFavorite(null);
  }

  async function saveEntry() {
    if (busyRef.current) return;
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > 1_000_000_000) {
      Alert.alert('Check the amount', 'Enter an amount greater than zero with up to two decimal places.');
      return;
    }
    const parsed = new Date(`${entryDate}T12:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== entryDate) {
      Alert.alert('Check the date', 'Enter a real date in YYYY-MM-DD format.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const saved = await api.createTransaction({ occurred_at: `${entryDate}T12:00:00.000Z`, amount: Number(amount), direction, merchant: merchant.trim(), category, recurring: false, capture_source: favoriteName ? 'favorite' : 'manual' });
      setAmount(''); setMerchant(''); setFavoriteName(''); setEditingFavorite(null); setEntryDate(localDate());
      await onSaved();
      Alert.alert(saved.sync_status ? 'Saved on this phone' : 'Entry saved', saved.sync_status ? 'It will appear in your account after the connection returns.' : 'Your entry is confirmed by the server.');
    } catch (error) {
      Alert.alert('Could not save entry', error instanceof Error ? error.message : 'Try again.');
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function saveFavorite() {
    if (!favoriteName.trim()) return Alert.alert('Name this favourite', 'A short name helps you find it next time.');
    const value = Number(amount);
    if (amount && (!Number.isFinite(value) || value <= 0 || !/^\d+(?:\.\d{1,2})?$/.test(amount))) return Alert.alert('Check the amount', 'Enter a positive amount with up to two decimal places, or leave it blank.');
    const payload = { name: favoriteName.trim(), amount: amount ? value : null, merchant: merchant.trim(), category, direction };
    try {
      if (editingFavorite == null) await api.createFavorite(payload);
      else await api.updateFavorite(editingFavorite, { ...payload, sort_order: favorites.find((f) => f.id === editingFavorite)?.sort_order ?? 0 });
      setFavoriteName(''); setEditingFavorite(null); await loadFavorites();
      Alert.alert('Favourite saved', 'It is saved to this account and can prefill a future entry.');
    } catch (error) { Alert.alert('Could not save favourite', error instanceof Error ? error.message : 'Try another name.'); }
  }

  async function removeFavorite(item: Favorite) {
    Alert.alert('Remove favourite?', `This removes “${item.name}” from shortcuts. Existing entries stay unchanged.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => { try { await api.deleteFavorite(item.id); await loadFavorites(); } catch (error) { Alert.alert('Could not remove favourite', error instanceof Error ? error.message : 'Try again.'); } } },
    ]);
  }

  async function moveFavorite(item: Favorite, offset: number) {
    const ordered = [...favorites].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    const index = ordered.findIndex((f) => f.id === item.id);
    const other = ordered[index + offset];
    if (!other) return;
    try {
      await Promise.all([
        api.updateFavorite(item.id, { ...item, sort_order: other.sort_order }),
        api.updateFavorite(other.id, { ...other, sort_order: item.sort_order }),
      ]);
      await loadFavorites();
    } catch (error) { Alert.alert('Could not reorder favourites', error instanceof Error ? error.message : 'Try again.'); }
  }

  function editFavorite(item: Favorite) {
    setEditingFavorite(item.id); setFavoriteName(item.name); setAmount(item.amount == null ? '' : String(item.amount));
    setMerchant(item.merchant); setCategory(item.category); setDirection(item.direction === 'income' ? 'income' : 'expense');
  }

  const suggestion = suggestedCategory(merchant);
  return <Card tone="blue">
    <Label>Quick entry</Label>
    <Muted>Record an expense or income in a few fields. Your date and category stay visible before saving.</Muted>
    {favorites.length > 0 ? <View style={styles.favorites}><Text style={styles.subheading}>Favourites</Text>{favorites.map((item) => <View key={item.id} style={styles.favoriteRow}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Use ${item.name} favourite`} onPress={() => chooseFavorite(item)} style={styles.favoriteUse}><Text style={styles.favoriteName}>{item.name}</Text><Text style={styles.favoriteDetail}>{item.category}{item.amount == null ? '' : ` · RM${item.amount.toFixed(2)}`}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${item.name} up`} onPress={() => moveFavorite(item, -1)} style={styles.orderButton}><Text style={styles.orderText}>↑</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${item.name} down`} onPress={() => moveFavorite(item, 1)} style={styles.orderButton}><Text style={styles.orderText}>↓</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} onPress={() => editFavorite(item)} style={styles.orderButton}><Text style={styles.orderText}>Edit</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${item.name}`} onPress={() => removeFavorite(item)} style={styles.orderButton}><Text style={styles.removeText}>×</Text></Pressable>
    </View>)}</View> : <Muted>No favourites yet. Fill in an entry and save it as a shortcut.</Muted>}
    {favoriteName ? <Text style={styles.selected}>{editingFavorite == null ? `Using “${favoriteName}” as a draft` : `Using “${favoriteName}” · save shortcut changes below if needed`}</Text> : null}
    <Field label="Amount (RM)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" />
    <Field label="Date (YYYY-MM-DD)" value={entryDate} onChangeText={setEntryDate} keyboardType="numeric" />
    <Field label="Merchant (optional)" value={merchant} onChangeText={setMerchant} placeholder="Campus cafe" />
    {recentCategories.length ? <View style={styles.recent}><Text style={styles.subheading}>Recent categories</Text><View style={styles.chips}>{recentCategories.map((value) => <Pressable accessibilityRole="button" key={value} onPress={() => setCategory(value)} style={[styles.chip, category === value && styles.chipSelected]}><Text style={[styles.chipText, category === value && styles.chipTextSelected]}>{value}</Text></Pressable>)}</View></View> : null}
    <Label>Category</Label>
    <View style={styles.picker}><Picker accessibilityLabel="Entry category" selectedValue={category} onValueChange={setCategory}>{categories.map((item) => <Picker.Item key={item} label={item} value={item} />)}</Picker></View>
    {suggestion && suggestion !== category ? <Pressable accessibilityRole="button" onPress={() => setCategory(suggestion)}><Text style={styles.suggestion}>Suggested from merchant: {suggestion} · Tap to use</Text></Pressable> : null}
    <View style={styles.directionRow}><View style={styles.directionText}><Text style={styles.subheading}>{direction === 'expense' ? 'Expense' : 'Income'}</Text><Muted>Switch for money received.</Muted></View><Switch accessibilityLabel="Record as income" value={direction === 'income'} onValueChange={(value) => setDirection(value ? 'income' : 'expense')} trackColor={{ true: colors.green }} /></View>
    <Button onPress={saveEntry} disabled={busy}>{busy ? 'Saving…' : direction === 'expense' ? 'Save expense' : 'Save income'}</Button>
    <Field label="Favourite name (optional)" value={favoriteName} onChangeText={setFavoriteName} placeholder="e.g. Usual lunch" />
    <Button variant="secondary" onPress={saveFavorite}>{editingFavorite == null ? 'Save these details as a favourite' : 'Save favourite changes'}</Button>
    {editingFavorite != null ? <Button variant="quiet" onPress={() => { setEditingFavorite(null); setFavoriteName(''); }}>Cancel favourite edit</Button> : null}
  </Card>;
}

const styles = StyleSheet.create({
  favorites: { gap: spacing.xs }, recent: { gap: spacing.xs }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, chip: { minHeight: 38, justifyContent: 'center', paddingHorizontal: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 20, backgroundColor: colors.card }, chipSelected: { borderColor: colors.blue, backgroundColor: colors.paleBlue }, chipText: { color: colors.navy, fontWeight: '700' }, chipTextSelected: { color: colors.blue }, subheading: { color: colors.navy, fontWeight: '800' }, favoriteRow: { flexDirection: 'row', alignItems: 'center', gap: 3, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 7 },
  favoriteUse: { flex: 1, minHeight: 44, justifyContent: 'center' }, favoriteName: { color: colors.navy, fontWeight: '800' }, favoriteDetail: { color: colors.muted, fontSize: 12 },
  orderButton: { minWidth: 30, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }, orderText: { color: colors.blue, fontWeight: '800', fontSize: 13 }, removeText: { color: colors.redDark, fontWeight: '900', fontSize: 18 },
  selected: { color: colors.blue, fontWeight: '700' }, picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.card },
  suggestion: { color: colors.blue, fontWeight: '700', paddingVertical: 6 }, directionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, directionText: { flex: 1, gap: 3 },
});
