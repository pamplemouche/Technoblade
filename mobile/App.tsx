import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ApiError, Status, TechnoClient } from './src/api';
import { AccountScreen } from './src/screens/Account';
import { InstructionsScreen } from './src/screens/Instructions';
import { RealmsScreen } from './src/screens/Realms';
import { StatusScreen } from './src/screens/Status';
import { loadServerUrl, saveServerUrl } from './src/storage';
import { colors, radius, spacing } from './src/theme';

type Tab = 'instructions' | 'account' | 'realms' | 'status';

const tabs: { key: Tab; label: string; icon: string }[] = [
  { key: 'instructions', label: 'Instructions', icon: '💬' },
  { key: 'account', label: 'Compte', icon: '🔑' },
  { key: 'realms', label: 'Realm', icon: '🌍' },
  { key: 'status', label: 'Statut', icon: '📡' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>('instructions');
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    loadServerUrl().then(setServerUrl);
  }, []);

  const client = useMemo(() => (serverUrl ? new TechnoClient(serverUrl) : null), [serverUrl]);

  const refresh = useCallback(async () => {
    if (!client) return;
    setChecking(true);
    try {
      setStatus(await client.status());
      setError(null);
    } catch (failure) {
      setStatus(null);
      setError(failure instanceof ApiError ? failure.message : 'Serveur injoignable');
    } finally {
      setChecking(false);
    }
  }, [client]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 8000);
    return () => clearInterval(interval);
  }, [refresh]);

  const updateServer = useCallback(async (value: string) => {
    const trimmed = value.trim().replace(/\/$/, '');
    setServerUrl(trimmed);
    await saveServerUrl(trimmed);
  }, []);

  if (!serverUrl || !client) {
    return (
      <SafeAreaView style={styles.loading}>
        <ActivityIndicator color={colors.accent} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor={colors.background} />
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>TechnoBlade</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {status?.auth.connected ? `Connecté : ${status.auth.gamertag}` : 'Compte non connecté'} ·{' '}
            {status?.bot.state ?? 'hors ligne'}
          </Text>
        </View>
        <Pressable onPress={refresh} style={styles.pill} accessibilityRole="button">
          {checking ? <ActivityIndicator size="small" color={colors.muted} /> : <Text style={styles.pillText}>↻</Text>}
        </Pressable>
      </View>

      {error ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{error}</Text>
          <Text style={styles.bannerHint}>
            Le serveur tourne sur l'ordinateur : lance `technoserver` et vérifie l'adresse.
          </Text>
          <ServerField value={serverUrl} onSubmit={updateServer} />
        </View>
      ) : null}

      <View style={styles.body}>
        {tab === 'instructions' ? <InstructionsScreen client={client} /> : null}
        {tab === 'account' ? <AccountScreen client={client} status={status} refresh={refresh} /> : null}
        {tab === 'realms' ? <RealmsScreen client={client} status={status} refresh={refresh} /> : null}
        {tab === 'status' ? <StatusScreen client={client} status={status} refresh={refresh} /> : null}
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
              <Text style={[styles.tabIcon, active && styles.tabTextActive]}>{item.icon}</Text>
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{item.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

function ServerField({ value, onSubmit }: { value: string; onSubmit: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  return (
    <View style={styles.serverRow}>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="http://192.168.1.10:8787"
        placeholderTextColor={colors.muted}
        style={styles.serverInput}
      />
      <Pressable onPress={() => onSubmit(draft)} style={styles.pill}>
        <Text style={styles.pillText}>OK</Text>
      </Pressable>
    </View>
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
    borderBottomColor: colors.border,
  },
  title: { color: colors.text, fontSize: 22, fontWeight: '700', letterSpacing: 0.2 },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 2 },
  pill: {
    minWidth: 40,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  pillText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  banner: {
    margin: spacing.lg,
    marginBottom: 0,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: '#331A18',
    gap: spacing.sm,
  },
  bannerText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  bannerHint: { color: colors.muted, fontSize: 12 },
  serverRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  serverInput: {
    flex: 1,
    color: colors.text,
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 40,
  },
  body: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingBottom: spacing.xs,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, gap: 2 },
  tabActive: { backgroundColor: colors.surfaceAlt },
  tabIcon: { fontSize: 18, opacity: 0.6 },
  tabText: { color: colors.muted, fontSize: 11 },
  tabTextActive: { color: colors.text, opacity: 1, fontWeight: '600' },
});
