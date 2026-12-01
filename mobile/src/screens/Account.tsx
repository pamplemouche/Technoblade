import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BridgeClient, BridgeError, BridgeStatus } from '../api';
import { Account, AuthError, DeviceCode, MicrosoftAuth } from '../auth/microsoft';
import { Realm, RealmsClient, RealmsError } from '../auth/realms';
import { BedrockClient, BedrockStatus, SpawnState } from '../bedrock/client';
import { parseEndpoint } from '../bedrock/ping';
import { randomUuid } from '../bedrock/uuid';
import { Badge, Body, Button, Card, ErrorText, Field, SectionTitle } from '../components/ui';
import { accountStore } from '../device/account';
import { loadServerUrl, saveServerUrl } from '../storage';
import { colors, radius, spacing } from '../theme';

interface Session {
  realm: string;
  status: BedrockStatus;
  detail?: string;
  version: string;
  spawn: SpawnState | null;
  messages: string[];
}

const auth = new MicrosoftAuth();
const realms = new RealmsClient();

export function AccountScreen() {
  const [account, setAccount] = useState<Account | null>(null);
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [realmList, setRealmList] = useState<Realm[] | null>(null);
  const [realmError, setRealmError] = useState<string | null>(null);
  const [loadingRealms, setLoadingRealms] = useState(false);

  const [bridgeUrl, setBridgeUrl] = useState('');
  const [bridgeDraft, setBridgeDraft] = useState('');
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [joinMessage, setJoinMessage] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [serverDraft, setServerDraft] = useState('127.0.0.1:19132');
  const sessionClient = useRef<BedrockClient | null>(null);
  const deadline = useRef(0);
  const polling = useRef(false);

  useEffect(() => {
    accountStore.load().then(setAccount);
    return accountStore.subscribe(setAccount);
  }, []);

  useEffect(() => {
    loadServerUrl().then((url) => {
      setBridgeUrl(url);
      setBridgeDraft(url);
    });
  }, []);

  const refreshBridge = useCallback(async (url: string) => {
    if (!url) return;
    try {
      setBridge(await new BridgeClient(url).status());
      setBridgeError(null);
    } catch (failure) {
      setBridge(null);
      setBridgeError(failure instanceof BridgeError ? failure.message : 'pont injoignable');
    }
  }, []);

  useEffect(() => {
    refreshBridge(bridgeUrl);
  }, [bridgeUrl, refreshBridge]);

  // MARK: - Connexion Microsoft

  const startLogin = async () => {
    setError(null);
    setBusy(true);
    try {
      const started = await auth.startDeviceCode();
      setCode(started);
      deadline.current = Date.now() + started.expiresIn * 1000;
      await Linking.openURL(started.verificationUri).catch(() => undefined);
    } catch (failure) {
      setError(failure instanceof AuthError ? failure.message : 'Microsoft injoignable');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!code || account) return;
    const interval = setInterval(async () => {
      if (polling.current) return;
      if (Date.now() > deadline.current) {
        setCode(null);
        setError('Code expiré, recommencez la connexion.');
        return;
      }
      polling.current = true;
      try {
        const state = await auth.poll(code.deviceCode);
        if (state.status === 'connected') {
          await accountStore.connect(state.account);
          setCode(null);
          setError(null);
        } else if (state.status === 'failed') {
          setCode(null);
          setError(state.message);
        }
      } catch (failure) {
        setCode(null);
        setError(failure instanceof AuthError ? failure.message : 'échange de jeton impossible');
      } finally {
        polling.current = false;
      }
    }, Math.max(2, code.interval) * 1000);
    return () => clearInterval(interval);
  }, [code, account]);

  const logout = async () => {
    await accountStore.disconnect();
    setRealmList(null);
    setJoinMessage(null);
  };

  // MARK: - Realms Bedrock

  const loadRealms = async () => {
    setLoadingRealms(true);
    setRealmError(null);
    try {
      const fresh = await accountStore.fresh();
      setRealmList(await realms.list(fresh));
    } catch (failure) {
      setRealmList(null);
      setRealmError(failure instanceof RealmsError || failure instanceof AuthError ? failure.message : 'Realms indisponibles');
    } finally {
      setLoadingRealms(false);
    }
  };

  const playOnRealm = async (realm: Realm) => {
    setJoinMessage(null);
    setRealmError(null);
    try {
      const fresh = await accountStore.fresh();
      const address = await realms.joinAddress(fresh, realm);
      if (!bridgeUrl) {
        setJoinMessage(`Adresse du Realm : ${address}. Le pont n’est pas configuré : Bedrock demande RakNet (UDP), hors de portée du téléphone.`);
        return;
      }
      const state = await new BridgeClient(bridgeUrl).startRealm(realm.id);
      setJoinMessage(`Pont : ${state.state}${state.message ? ` — ${state.message}` : ''}`);
      refreshBridge(bridgeUrl);
    } catch (failure) {
      setRealmError(
        failure instanceof RealmsError || failure instanceof BridgeError || failure instanceof AuthError
          ? failure.message
          : 'Realm injoignable',
      );
    }
  };

  /**
   * Ouvre une vraie session Bedrock depuis le téléphone (RakNet + login + AES).
   * Hors ligne uniquement : les Realms exigent la chaîne Xbox, pas encore branchée.
   */
  const openSession = async (host: string, port: number, label: string, note?: string) => {
    sessionClient.current?.close('session remplacée');
    sessionClient.current = null;
    setRealmError(null);
    setJoinMessage(null);

    const state: Session = { realm: label, status: 'connecting', detail: note, version: '', spawn: null, messages: [] };
    const publish = () => setSession({ ...state, messages: [...state.messages] });

    const client = new BedrockClient();
    client.onStatus = (status: BedrockStatus, detail?: string) => {
      state.status = status;
      if (detail !== undefined) state.detail = detail;
      publish();
    };
    client.onSpawn = (spawn: SpawnState) => {
      state.spawn = spawn;
      publish();
    };
    client.onChat = (message: string) => {
      state.messages = [...state.messages.slice(-60), message];
      publish();
    };
    client.onError = (failure: Error) => {
      state.status = 'error';
      state.detail = failure.message;
      publish();
    };
    client.onDisconnect = (message: string) => {
      state.status = 'closed';
      state.detail = message;
      publish();
    };
    sessionClient.current = client;
    publish();

    try {
      await client.connect({
        host,
        port,
        address: host,
        profile: { name: 'LeBlade', uuid: randomUuid() },
        deviceOS: Platform.OS === 'android' ? 1 : Platform.OS === 'ios' ? 2 : 7,
      });
      state.version = client.version;
      publish();
    } catch (failure) {
      state.status = 'error';
      state.detail = failure instanceof Error ? failure.message : 'connexion impossible';
      publish();
    }
  };

  const joinRealm = async (realm: Realm) => {
    try {
      const fresh = await accountStore.fresh();
      const address = await realms.joinAddress(fresh, realm);
      const endpoint = parseEndpoint(address);
      await openSession(
        endpoint.host,
        endpoint.port,
        realm.name,
        'Session hors ligne : un Realm exige la chaîne Xbox, pas encore branchée.',
      );
    } catch (failure) {
      setRealmError(
        failure instanceof RealmsError || failure instanceof AuthError ? failure.message : 'Realm injoignable',
      );
    }
  };

  const openManualServer = async () => {
    const trimmed = serverDraft.trim();
    const [host, rawPort] = trimmed.split(':');
    const port = Number(rawPort ?? 19132);
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
      setRealmError('Adresse attendue au format hôte:port (ex. 192.168.1.20:19132)');
      return;
    }
    await openSession(host, port, `${host}:${port}`);
  };

  const sendChat = () => {
    const message = chatDraft.trim();
    if (!message || !sessionClient.current) return;
    sessionClient.current.sendChat(message);
    setChatDraft('');
  };

  const leaveSession = () => {
    sessionClient.current?.close('départ volontaire');
    sessionClient.current = null;
    setSession(null);
  };

  const applyBridge = async () => {
    const trimmed = bridgeDraft.trim().replace(/\/$/, '');
    setBridgeUrl(trimmed);
    await saveServerUrl(trimmed);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>Compte Microsoft</SectionTitle>
          <Badge label={account ? 'connecté' : 'hors ligne'} tone={account ? 'success' : 'neutral'} />
        </View>
        <Body muted>
          Connexion par code d’appareil : aucun mot de passe ne transite par l’application, et le jeton
          Xbox reste dans le trousseau du téléphone. C’est ce compte qui ouvre vos Realms Bedrock.
        </Body>

        {account ? (
          <>
            <Row label="Gamertag" value={account.gamertag || '—'} />
            <Row label="XUID" value={account.xuid || '—'} />
            <Button title="Se déconnecter" variant="danger" onPress={logout} />
          </>
        ) : code ? (
          <View style={styles.codeBox}>
            <Text style={styles.codeLabel}>Code à saisir sur {code.verificationUri}</Text>
            <Text style={styles.code}>{code.userCode}</Text>
            <Body muted>L’application vérifie automatiquement toutes les {code.interval} secondes.</Body>
            <Button title="Ouvrir la page Microsoft" variant="secondary" onPress={() => Linking.openURL(code.verificationUri)} />
            <Button title="Annuler" variant="danger" onPress={() => setCode(null)} />
          </View>
        ) : (
          <Button title="Se connecter avec Microsoft" loading={busy} onPress={startLogin} />
        )}
        <ErrorText>{error}</ErrorText>
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Realms Bedrock</SectionTitle>
          <Button title="Charger" variant="secondary" loading={loadingRealms} disabled={!account} onPress={loadRealms} />
        </View>
        {!account ? <Body muted>Connectez d’abord un compte Microsoft.</Body> : null}
        {realmList?.length === 0 ? <Body muted>Aucun Realm sur ce compte.</Body> : null}
        {realmList?.map((realm) => (
          <View key={realm.id} style={styles.realm}>
            <View style={{ flex: 1 }}>
              <Text style={styles.realmName}>{realm.name}</Text>
              <Text style={styles.realmMeta}>
                {realm.state} · {realm.playerCount}/{realm.maxPlayers} · id {realm.id}
              </Text>
            </View>
            <View style={styles.actions}>
              <Pressable onPress={() => joinRealm(realm)} style={styles.probeButton}>
                <Text style={styles.probeText}>Session</Text>
              </Pressable>
              <Pressable
                onPress={() => playOnRealm(realm)}
                style={[styles.playButton, !RealmsClient.isJoinable(realm) && { opacity: 0.4 }]}
              >
                <Text style={styles.playText}>Jouer</Text>
              </Pressable>
            </View>
          </View>
        ))}
        <ErrorText>{realmError}</ErrorText>
        <View style={styles.serverRow}>
          <Field label="Serveur Bedrock" value={serverDraft} onChangeText={setServerDraft} placeholder="hôte:port" />
          <Button title="Se connecter" variant="secondary" onPress={openManualServer} />
        </View>
        {session ? (
          <View style={styles.probeBox}>
            <View style={styles.row}>
              <Text style={styles.probeTitle}>Session · {session.realm}</Text>
              <Badge
                label={session.status}
                tone={session.status === 'playing' ? 'success' : session.status === 'error' ? 'danger' : 'accent'}
              />
            </View>
            <Text style={styles.probeLine}>
              {session.version ? `${session.version} · ` : ''}
              {session.spawn
                ? `en jeu (${session.spawn.gamemode}) à ${session.spawn.position.x.toFixed(1)} / ${session.spawn.position.y.toFixed(1)} / ${session.spawn.position.z.toFixed(1)}`
                : 'hors du monde'}
            </Text>
            {session.detail ? <Text style={styles.probeHint}>{session.detail}</Text> : null}
            {session.messages.length ? (
              <Text style={styles.probeLine}>{session.messages.slice(-4).join('\n')}</Text>
            ) : (
              <Text style={styles.probeHint}>Aucun message reçu pour l’instant.</Text>
            )}
            <View style={styles.serverRow}>
              <Field label="Parler au nom du Blade" value={chatDraft} onChangeText={setChatDraft} placeholder="gg" />
              <Button title="Envoyer" variant="secondary" onPress={sendChat} />
            </View>
            <Button title="Quitter la session" variant="danger" onPress={leaveSession} />
          </View>
        ) : null}
        {joinMessage ? <Text style={styles.ok}>{joinMessage}</Text> : null}
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Pont Bedrock</SectionTitle>
          <Badge label={bridge ? bridge.bot.state : 'hors ligne'} tone={bridge ? 'accent' : 'neutral'} />
        </View>
        <Body muted>
          Un Realm exige la chaîne Xbox signée par Microsoft : le pont (ordinateur sur le même Wi-Fi,
          `swift run technoserver`) s’en charge. L’app lui envoie l’identifiant du Realm. Pour un
          serveur Bedrock hors ligne, utilisez le champ ci-dessus : le téléphone s’y connecte seul.
        </Body>
        <View style={styles.inline}>
          <View style={{ flex: 1 }}>
            <Field
              label="Adresse du pont"
              value={bridgeDraft}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="http://192.168.1.10:8787"
              onChangeText={setBridgeDraft}
            />
          </View>
          <Button title="OK" variant="secondary" onPress={applyBridge} />
        </View>
        {bridge ? (
          <Body muted>
            {bridge.auth.connected ? `Pont connecté : ${bridge.auth.gamertag ?? 'compte lié'}` : 'Pont sans compte Microsoft'} ·{' '}
            {bridge.capabilities.bedrock_realms ? 'pont Bedrock disponible' : bridge.capabilities.reason}
          </Body>
        ) : null}
        <ErrorText>{bridgeError}</ErrorText>
      </Card>
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  inline: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-end' },
  rowLabel: { color: colors.muted, fontSize: 13 },
  rowValue: { color: colors.text, fontSize: 13, fontWeight: '600' },
  codeBox: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.sm,
    alignItems: 'center',
  },
  codeLabel: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  code: { color: colors.text, fontSize: 30, fontWeight: '700', letterSpacing: 6 },
  realm: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  realmName: { color: colors.text, fontSize: 15, fontWeight: '600' },
  realmMeta: { color: colors.muted, fontSize: 12, marginTop: 2 },
  playButton: {
    backgroundColor: colors.accent,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  playText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  ok: { color: colors.success, fontSize: 13 },
  actions: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  probeButton: {
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  probeText: { color: colors.text, fontSize: 13 },
  serverRow: { gap: spacing.sm },
  probeBox: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.xs,
  },
  probeTitle: { color: colors.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6 },
  probeLine: { color: colors.text, fontSize: 14 },
  probeHint: { color: colors.muted, fontSize: 12 },
});
