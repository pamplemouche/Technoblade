import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError, BotState, Realm, Status, TechnoClient } from '../api';
import { Badge, Body, Button, Card, ErrorText, Field, SectionTitle } from '../components/ui';
import { colors, radius, spacing } from '../theme';

export function RealmsScreen({
  client,
  status,
  refresh,
}: {
  client: TechnoClient;
  status: Status | null;
  refresh: () => void;
}) {
  const [realms, setRealms] = useState<Realm[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [host, setHost] = useState('');
  const [bot, setBot] = useState<BotState | null>(status?.bot ?? null);

  const connected = status?.auth.connected ?? false;

  const load = useCallback(async () => {
    if (!connected) return;
    setLoading(true);
    setError(null);
    try {
      const list = await client.realms();
      setRealms(list);
      setSelected((current) => current ?? list.find((realm) => realm.joinable)?.id ?? null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Liste indisponible');
    } finally {
      setLoading(false);
    }
  }, [client, connected]);

  useEffect(() => {
    load();
  }, [load]);

  const startOnRealm = useCallback(async () => {
    if (!selected) return;
    setError(null);
    setNotice(null);
    try {
      const state = await client.startBotOnRealm(selected);
      setBot(state);
      setNotice(state.message ?? `Bot ${state.state} sur ${state.target ?? 'le Realm'}`);
      refresh();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Démarrage impossible');
    }
  }, [client, refresh, selected]);

  const startOnJava = useCallback(async () => {
    if (!host.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const [address, portText] = host.trim().split(':');
      const state = await client.startBotOnServer(address, Number(portText ?? 25565));
      setBot(state);
      setNotice(`Bot ${state.state} sur ${state.target ?? host}`);
      refresh();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Démarrage impossible');
    }
  }, [client, host, refresh]);

  const stop = useCallback(async () => {
    try {
      const state = await client.stopBot();
      setBot(state);
      setNotice('Bot arrêté');
      refresh();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Arrêt impossible');
    }
  }, [client, refresh]);

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.muted} />}
    >
      <Card>
        <View style={styles.row}>
          <SectionTitle>Bot</SectionTitle>
          <Badge
            label={bot?.state ?? 'inconnu'}
            tone={bot?.state === 'running' ? 'success' : bot?.state === 'failed' ? 'danger' : 'neutral'}
          />
        </View>
        <Body muted>{bot?.target ? `Cible : ${bot.target}` : 'Aucune session en cours.'}</Body>
        {bot?.message ? <Text style={styles.warn}>{bot.message}</Text> : null}
        <Button title="Arrêter le bot" variant="danger" onPress={stop} disabled={bot?.state !== 'running'} />
      </Card>

      <Card>
        <SectionTitle>Mes Realms</SectionTitle>
        {!connected ? (
          <Body muted>Connecte d'abord un compte Microsoft dans l'onglet Compte.</Body>
        ) : realms.length === 0 ? (
          <Body muted>Aucun Realm sur ce compte, ou liste non chargée.</Body>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {realms.map((realm) => {
              const active = realm.id === selected;
              return (
                <Pressable
                  key={realm.id}
                  onPress={() => setSelected(realm.id)}
                  style={[styles.realm, active && styles.realmActive]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.realmName}>{realm.name}</Text>
                    <Text style={styles.realmMeta}>
                      {realm.players}/{realm.max_players} joueurs · {realm.state}
                    </Text>
                  </View>
                  <Badge label={realm.joinable ? 'ouvert' : 'fermé'} tone={realm.joinable ? 'success' : 'warning'} />
                </Pressable>
              );
            })}
          </View>
        )}
        <Button
          title="Démarrer sur le Realm sélectionné"
          onPress={startOnRealm}
          disabled={!selected}
          loading={false}
        />
        <Body muted>
          Bedrock : le serveur renvoie une erreur explicite tant que le pont gophertunnel
          n'est pas installé. L'adresse du Realm est tout de même résolue et affichée.
        </Body>
      </Card>

      <Card>
        <SectionTitle>Serveur Java</SectionTitle>
        <Body muted>Pour un serveur Java classique, donne l'adresse et le port.</Body>
        <Field
          label="Adresse"
          value={host}
          onChangeText={setHost}
          placeholder="play.exemple.net:25565"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Button title="Démarrer sur ce serveur" variant="secondary" onPress={startOnJava} disabled={!host.trim()} />
      </Card>

      <ErrorText>{error}</ErrorText>
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  realm: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  realmActive: { borderColor: colors.accent },
  realmName: { color: colors.text, fontSize: 15, fontWeight: '600' },
  realmMeta: { color: colors.muted, fontSize: 12 },
  warn: { color: colors.warning, fontSize: 13 },
  notice: { color: colors.muted, fontSize: 13 },
});
