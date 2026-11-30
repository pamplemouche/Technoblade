import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError, LogEntry, Status, TechnoClient } from '../api';
import { Badge, Body, Button, Card, ErrorText, SectionTitle } from '../components/ui';
import { colors, radius, spacing } from '../theme';

const levelTone: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'accent'> = {
  info: 'neutral',
  auth: 'success',
  mind: 'accent',
  bot: 'accent',
  instruction: 'success',
  warn: 'warning',
  error: 'danger',
};

export function StatusScreen({ client, status, refresh }: { client: TechnoClient; status: Status | null; refresh: () => void }) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef(0);
  const alive = useRef(true);

  const tick = useCallback(async () => {
    try {
      const fresh = await client.logs(cursor.current);
      if (fresh.length) {
        cursor.current = fresh[fresh.length - 1].index;
        setEntries((current) => [...current, ...fresh].slice(-200));
      }
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Journal indisponible');
    }
  }, [client]);

  useEffect(() => {
    alive.current = true;
    const interval = setInterval(() => {
      if (alive.current) tick();
    }, 2500);
    tick();
    return () => {
      alive.current = false;
      clearInterval(interval);
    };
  }, [tick]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>État</SectionTitle>
          <Button title="Rafraîchir" variant="secondary" onPress={refresh} />
        </View>
        <Row label="Bot" value={status?.bot.state ?? '—'} />
        <Row label="Cible" value={status?.bot.target ?? 'aucune'} />
        <Row label="Compte" value={status?.auth.connected ? status.auth.gamertag ?? 'connecté' : 'hors ligne'} />
        <Row
          label="Esprit"
          value={status?.mind ? `${status.mind.parameters} paramètres · ${status.mind.chunks} fiches` : 'non chargé'}
        />
        <Row label="Serveurs Java" value={status?.capabilities.java_servers ? 'pris en charge' : 'non'} />
        <Row label="Realms Bedrock" value={status?.capabilities.bedrock_realms ? 'pris en charge' : 'via pont requis'} />
        {status?.capabilities.bedrock_realms === false ? (
          <Body muted>{status.capabilities.reason}</Body>
        ) : null}
      </Card>

      <Card>
        <SectionTitle>Journal</SectionTitle>
        <ErrorText>{error}</ErrorText>
        {entries.length === 0 ? (
          <Body muted>Aucun événement pour l'instant.</Body>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {entries.slice(-60).map((entry) => (
              <View key={entry.index} style={styles.logRow}>
                <Badge label={entry.level} tone={levelTone[entry.level] ?? 'neutral'} />
                <Text style={styles.logText}>{entry.message}</Text>
              </View>
            ))}
          </View>
        )}
      </Card>
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  rowLabel: { color: colors.muted, fontSize: 13 },
  rowValue: { color: colors.text, fontSize: 13, flexShrink: 1, textAlign: 'right' },
  logRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    padding: spacing.sm,
  },
  logText: { color: colors.text, fontSize: 12, flex: 1, lineHeight: 17 },
});
