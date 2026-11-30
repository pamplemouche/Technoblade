import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError, DeviceCode, Status, TechnoClient } from '../api';
import { Badge, Body, Button, Card, ErrorText, SectionTitle } from '../components/ui';
import { colors, radius, spacing } from '../theme';

export function AccountScreen({ client, status, refresh }: { client: TechnoClient; status: Status | null; refresh: () => void }) {
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [state, setState] = useState<'idle' | 'waiting' | 'done'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelled = useRef(false);

  useEffect(() => () => {
    cancelled.current = true;
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const connected = status?.auth.connected ?? false;

  const poll = useCallback(
    async (deviceCode: string) => {
      if (cancelled.current) return;
      try {
        const state = await client.pollDeviceLogin(deviceCode);
        if (cancelled.current) return;
        if (state.status === 'connected') {
          setState('done');
          setMessage(`Connecté : ${state.gamertag}`);
          refresh();
          return;
        }
        if (state.status === 'failed') {
          setState('idle');
          setError(state.message);
          return;
        }
        timer.current = setTimeout(() => poll(deviceCode), 5000);
      } catch (failure) {
        if (cancelled.current) return;
        setError(failure instanceof ApiError ? failure.message : 'Sondage impossible');
        setState('idle');
      }
    },
    [client, refresh],
  );

  const start = useCallback(async () => {
    setError(null);
    setMessage(null);
    setState('waiting');
    try {
      const device = await client.startDeviceLogin();
      setCode(device);
      timer.current = setTimeout(() => poll(device.device_code), device.interval * 1000);
    } catch (failure) {
      setState('idle');
      setError(failure instanceof ApiError ? failure.message : 'Connexion impossible');
    }
  }, [client, poll]);

  const logout = useCallback(async () => {
    try {
      await client.logout();
      refresh();
      setState('idle');
      setCode(null);
      setMessage('Compte déconnecté');
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Déconnexion impossible');
    }
  }, [client, refresh]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>Compte Microsoft</SectionTitle>
          <Badge label={connected ? 'connecté' : 'hors ligne'} tone={connected ? 'success' : 'neutral'} />
        </View>
        {connected ? (
          <Body>
            Joueur : {status?.auth.gamertag ?? 'inconnu'}
            {status?.auth.xuid ? `\nXUID : ${status.auth.xuid}` : ''}
          </Body>
        ) : (
          <Body muted>
            La connexion se fait sur le site de Microsoft : l'app affiche un code, tu le
            saisis sur le lien officiel, et le serveur garde le jeton. Aucun mot de passe
            ne passe par l'application.
          </Body>
        )}
        <ErrorText>{error}</ErrorText>
        {message ? <Text style={styles.success}>{message}</Text> : null}
        {code && state !== 'done' ? (
          <View style={styles.codeBox}>
            <Text style={styles.codeLabel}>Code à saisir</Text>
            <Text selectable style={styles.code}>{code.user_code}</Text>
            <Button title="Ouvrir le site Microsoft" variant="secondary" onPress={() => Linking.openURL(code.verification_uri)} />
            <Text style={styles.hint}>{code.message}</Text>
            {state === 'waiting' ? <Text style={styles.hint}>En attente de validation…</Text> : null}
          </View>
        ) : null}
        {connected ? (
          <Button title="Déconnecter le compte" variant="danger" onPress={logout} />
        ) : (
          <Button title="Connecter un compte Microsoft" onPress={start} loading={state === 'waiting'} disabled={state === 'waiting'} />
        )}
      </Card>

      <Card>
        <SectionTitle>Ce que le compte permet</SectionTitle>
        <Body muted>
          Avec un compte connecté, le serveur peut lister tes Realms et demander leur
          adresse de connexion. Le jeu sur Bedrock demande encore le pont gophertunnel :
          l'app le dit clairement au lieu de faire semblant.
        </Body>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  codeBox: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.sm,
    alignItems: 'center',
  },
  codeLabel: { color: colors.muted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  code: { color: colors.text, fontSize: 30, fontWeight: '700', letterSpacing: 4 },
  hint: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  success: { color: colors.success, fontSize: 14 },
});
