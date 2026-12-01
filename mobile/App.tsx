import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { LocalSession, SessionSnapshot } from './src/device/session';
import { BedrockScreen } from './src/screens/Bedrock';
import { DashboardScreen } from './src/screens/Dashboard';
import { DeviceScreen } from './src/screens/Device';
import { MindScreen } from './src/screens/Mind';
import { PlayScreen } from './src/screens/Play';
import { colors, spacing } from './src/theme';

type Tab = 'play' | 'bedrock' | 'dashboard' | 'mind' | 'device';

const tabs: { key: Tab; label: string; icon: string }[] = [
  { key: 'play', label: 'Partie', icon: '⛏' },
  { key: 'bedrock', label: 'Bedrock', icon: '🧱' },
  { key: 'dashboard', label: 'HUD', icon: '📊' },
  { key: 'mind', label: 'Esprit', icon: '🧠' },
  { key: 'device', label: 'Appareil', icon: '📱' }
];

export default function App() {
  const [tab, setTab] = useState<Tab>('play');
  const [session, setSession] = useState<LocalSession | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);

  useEffect(() => {
    let alive = true;
    LocalSession.create().then((created) => {
      if (!alive) return;
      setSession(created);
      setSnapshot(created.snapshot());
      created.subscribe(setSnapshot);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!session || !snapshot) {
    return (
      <SafeAreaView style={styles.loading}>
        <ActivityIndicator color={colors.accent} />
      </SafeAreaView>
    );
  }

  const subtitle =
    snapshot.state === 'playing'
      ? `en jeu · ${snapshot.config.host}`
      : snapshot.state === 'connecting'
        ? 'connexion…'
        : snapshot.state === 'failed'
          ? 'échec de connexion'
          : 'prêt sur cet appareil';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor={colors.background} />
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{snapshot.config.name}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
        <View style={[styles.dot, { backgroundColor: snapshot.state === 'playing' ? colors.success : colors.border }]} />
      </View>

      <View style={styles.body}>
        {/* Bedrock reste monté : le client RakNet et le HUD partagent la même session. */}
        <View
          style={[styles.screen, tab !== 'bedrock' && styles.hidden]}
          pointerEvents={tab === 'bedrock' ? 'auto' : 'none'}
        >
          <BedrockScreen onOpenDashboard={() => setTab('dashboard')} />
        </View>
        {tab === 'play' ? <PlayScreen session={session} snapshot={snapshot} /> : null}
        {tab === 'dashboard' ? <DashboardScreen /> : null}
        {tab === 'mind' ? <MindScreen session={session} /> : null}
        {tab === 'device' ? <DeviceScreen session={session} snapshot={snapshot} /> : null}
      </View>

      <View style={styles.tabBar}>
        {tabs.map((item) => {
          const active = item.key === tab;
          return (
            <Pressable
              key={item.key}
              onPress={() => setTab(item.key)}
              style={[styles.tab, active && styles.tabActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text style={styles.tabIcon}>{item.icon}</Text>
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{item.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border
  },
  title: { color: colors.text, fontSize: 20, fontWeight: '700', letterSpacing: 0.2 },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 2 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  body: { flex: 1 },
  screen: { flex: 1 },
  hidden: { display: 'none' },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingBottom: spacing.xs
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, gap: 2 },
  tabActive: { backgroundColor: colors.surfaceAlt },
  tabIcon: { fontSize: 18 },
  tabText: { color: colors.muted, fontSize: 11 },
  tabTextActive: { color: colors.text, fontWeight: '600' }
});
