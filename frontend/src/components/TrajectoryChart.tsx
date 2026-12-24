import { useMemo, useState } from 'react';
import { Dimensions, GestureResponderEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, spacing } from '../constants/theme';
import type { AppState } from '../lib/types';

type Mode = 'current' | 'projected';

function displayDate(value: string) {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

export function TrajectoryChart({ points }: { points: AppState['trajectory'] }) {
  const [mode, setMode] = useState<Mode>('current');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const width = Math.max(260, Dimensions.get('window').width - 64);
  const height = 190;
  const horizontalPadding = 12;

  const chart = useMemo(() => {
    if (!points.length) return { dots: [], lines: [], grid: [], budgetY: 0, max: 0, last: 0, selectedIndices: [] as number[] };
    const max = Math.max(...points.map((point) => Math.max(point.budget_limit, point.current_spending, point.projected_spending ?? 0)), 1);
    const step = Math.max(1, Math.ceil(points.length / 16));
    const selectedIndices = points.map((_, index) => index).filter((index) => index % step === 0 || index === points.length - 1);
    const selected = selectedIndices.map((index) => points[index]);
    // The projected view uses recorded totals before the forecast starts.
    const values = selected.map((point) => mode === 'current' ? point.current_spending : (point.projected_spending ?? point.current_spending));
    const plotWidth = width - horizontalPadding * 2;
    const coords = values.map((value, index) => ({ x: horizontalPadding + (index / Math.max(1, values.length - 1)) * plotWidth, y: height - 22 - (value / max) * (height - 42), sourceIndex: selectedIndices[index] }));
    const lines = coords.slice(1).map((point, index) => { const previous = coords[index]; const dx = point.x - previous.x; const dy = point.y - previous.y; return { left: previous.x, top: previous.y, length: Math.sqrt(dx * dx + dy * dy), angle: Math.atan2(dy, dx) }; });
    const grid = [0.25, 0.5, 0.75].map((fraction) => ({ top: height - 22 - fraction * (height - 42), label: `RM${Math.round(max * fraction)}` }));
    return { dots: coords, lines, grid, budgetY: height - 22 - (points[0].budget_limit / max) * (height - 42), max, last: values[values.length - 1] ?? 0, selectedIndices };
  }, [mode, points, width]);

  if (!points.length) return <View style={styles.empty}><Text style={styles.emptyTitle}>Your trajectory will appear here</Text><Text style={styles.emptyText}>Log a few entries to see current and projected spending.</Text></View>;

  function selectPoint(event: GestureResponderEvent) {
    const x = Math.max(horizontalPadding, Math.min(width - horizontalPadding, event.nativeEvent.locationX));
    const plotWidth = width - horizontalPadding * 2;
    const position = Math.round(((x - horizontalPadding) / plotWidth) * Math.max(0, chart.selectedIndices.length - 1));
    setSelectedIndex(chart.selectedIndices[position] ?? points.length - 1);
  }

  const selectedPoint = selectedIndex == null ? null : points[selectedIndex];
  const selectedValue = selectedPoint ? (mode === 'current' ? selectedPoint.current_spending : (selectedPoint.projected_spending ?? selectedPoint.current_spending)) : null;
  const selectedIsRecordedFallback = Boolean(selectedPoint && mode === 'projected' && selectedPoint.projected_spending == null);
  const total = selectedValue ?? chart.last;

  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel="Spending trajectory chart. Tap to inspect a date." onPress={selectPoint} style={[styles.chart, { width, height }]}>
      {chart.grid.map((line) => <View key={line.label} style={[styles.gridLine, { top: line.top, width: width - horizontalPadding * 2, left: horizontalPadding }]}><Text style={styles.gridLabel}>{line.label}</Text></View>)}
      <View style={[styles.budgetLine, { top: chart.budgetY, width: width - horizontalPadding * 2, left: horizontalPadding }]} />
      <Text style={styles.budgetLabel}>BUDGET RM{Math.round(points[0].budget_limit)}</Text>
      {chart.lines.map((line, index) => <View key={`line-${index}`} style={[styles.line, { left: line.left, top: line.top, width: line.length, transform: [{ rotate: `${line.angle}rad` }] }]} />)}
      {chart.dots.map((point, index) => {
        const selected = point.sourceIndex === selectedIndex;
        return <Pressable key={`dot-${index}`} accessibilityRole="button" accessibilityLabel={`Select spending on ${displayDate(points[point.sourceIndex].date)}`} onPress={() => setSelectedIndex(point.sourceIndex)} style={[styles.pointTouch, { left: point.x - 20, top: point.y - 20 }]}><View style={[styles.dot, selected && styles.selectedDot]} /></Pressable>;
      })}
      <Text style={styles.axisStart}>{points[0].date.slice(5)}</Text>
      <Text style={styles.axisEnd}>{points[points.length - 1].date.slice(5)}</Text>
      <Text style={styles.tapHint}>Tap a point for details</Text>
    </Pressable>
    <View style={styles.legend}><View style={styles.legendItem}><View style={styles.legendDot} /><Text style={styles.legendText}>{mode === 'current' ? 'Recorded spending' : 'Projected spending'}</Text></View><Text style={styles.total}>RM{total.toFixed(2)}</Text></View>
    {selectedPoint ? <View style={styles.selectionCard}><View style={styles.selectionHeader}><Text style={styles.selectionDate}>{displayDate(selectedPoint.date)}</Text><Text style={styles.selectionMode}>{selectedIsRecordedFallback ? 'Recorded spending' : mode === 'current' ? 'Recorded spending' : 'Projected spending'}</Text></View><Text style={styles.selectionAmount}>RM{selectedValue?.toFixed(2) ?? '0.00'}</Text><Text style={styles.selectionText}>{selectedIsRecordedFallback ? 'No projection is available for this past date.' : mode === 'current' ? 'Cumulative spending recorded by this date.' : 'Cumulative spending expected by this date.'}</Text><Text style={styles.selectionBudget}>Budget limit: RM{selectedPoint.budget_limit.toFixed(2)}</Text></View> : <Text style={styles.selectionPrompt}>Tap any point to see the date and amount spent.</Text>}
    <View style={styles.slider}><Pressable onPress={() => { setMode('current'); setSelectedIndex(null); }} style={[styles.sliderButton, mode === 'current' && styles.sliderActive]}><Text style={[styles.sliderText, mode === 'current' && styles.sliderActiveText]}>Current spending</Text></Pressable><Pressable onPress={() => { setMode('projected'); setSelectedIndex(null); }} style={[styles.sliderButton, mode === 'projected' && styles.sliderActive]}><Text style={[styles.sliderText, mode === 'projected' && styles.sliderActiveText]}>Projected spending</Text></Pressable></View>
  </View>;
}

const styles = StyleSheet.create({
  chart: { backgroundColor: colors.card, borderRadius: 16, overflow: 'hidden', marginTop: spacing.sm, borderWidth: 1, borderColor: colors.border },
  gridLine: { position: 'absolute', height: 1, borderTopWidth: 1, borderStyle: 'dotted', borderColor: colors.border },
  gridLabel: { position: 'absolute', right: 4, top: -14, color: colors.muted, fontSize: 9 },
  budgetLine: { position: 'absolute', height: 1, borderTopWidth: 2, borderStyle: 'dashed', borderColor: colors.red },
  budgetLabel: { position: 'absolute', right: 10, top: 5, color: colors.redDark, fontSize: 10, fontWeight: '900' },
  line: { position: 'absolute', height: 4, backgroundColor: colors.blue, borderRadius: 4, transformOrigin: 'left center' },
  pointTouch: { position: 'absolute', width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.blue, borderWidth: 2, borderColor: colors.card },
  selectedDot: { width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: colors.navy },
  axisStart: { position: 'absolute', bottom: 5, left: 8, color: colors.muted, fontSize: 11, fontWeight: '700' },
  axisEnd: { position: 'absolute', bottom: 5, right: 8, color: colors.muted, fontSize: 11, fontWeight: '700' },
  tapHint: { position: 'absolute', bottom: 5, alignSelf: 'center', color: colors.muted, fontSize: 10, fontWeight: '700' },
  legend: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.xs },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.blue },
  legendText: { color: colors.muted, fontSize: 12 },
  total: { color: colors.navy, fontWeight: '900', fontSize: 18 },
  selectionCard: { backgroundColor: colors.paleBlue, borderRadius: 12, padding: spacing.sm, marginTop: spacing.sm, borderWidth: 1, borderColor: colors.blueSoft },
  selectionHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  selectionDate: { color: colors.navy, fontWeight: '900', fontSize: 14 },
  selectionMode: { color: colors.blue, fontWeight: '800', fontSize: 12 },
  selectionAmount: { color: colors.navy, fontWeight: '900', fontSize: 24, marginTop: 3 },
  selectionText: { color: colors.muted, fontSize: 12, marginTop: 2 },
  selectionBudget: { color: colors.navy, fontSize: 12, fontWeight: '700', marginTop: 6 },
  selectionPrompt: { color: colors.muted, fontSize: 12, marginTop: spacing.sm },
  slider: { flexDirection: 'row', backgroundColor: colors.paleBlue, padding: 4, borderRadius: 14, marginTop: spacing.sm },
  sliderButton: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 11 },
  sliderActive: { backgroundColor: colors.card, shadowColor: colors.navy, shadowOpacity: 0.1, shadowRadius: 4, elevation: 1 },
  sliderText: { color: colors.muted, fontSize: 12, fontWeight: '800' },
  sliderActiveText: { color: colors.blue },
  empty: { paddingVertical: spacing.lg },
  emptyTitle: { color: colors.navy, fontWeight: '900', fontSize: 16 },
  emptyText: { color: colors.muted, marginTop: 4, lineHeight: 20 },
});
