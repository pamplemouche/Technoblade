import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Account, AuthError, DeviceCode, MicrosoftAuth, NETHERNET_IDP_DOMAIN } from '../auth/microsoft';
import { MULTIPLAYER_RELYING_PARTY, fetchMinecraftChain } from '../auth/mojang';
import { Realm, RealmsClient, RealmsError } from '../auth/realms';
import { BedrockAgent, BedrockAgentOptions } from '../bedrock/agent';
import { BedrockClient, BedrockStatus, SpawnState } from '../bedrock/client';
import { LATEST_PROTOCOL_VERSION } from '../bedrock/codec';
import { bedrockLive } from '../bedrock/live';
import { KeyPair, generateKeyPair } from '../bedrock/crypto';
import { Profile } from '../bedrock/login';
import { parseEndpoint } from '../bedrock/ping';
import { MAX_CONNECT_ATTEMPTS, isRetryableConnectError, retryDelayMs } from '../bedrock/retry';
import { randomUuid } from '../bedrock/uuid';
import { Badge, Body, Button, Card, ErrorText, Field, SectionTitle } from '../components/ui';
import { accountStore } from '../device/account';
import { connectRealm as connectRealmGoCore } from '../../modules/technoblade-core/src';
import { colors, radius, spacing } from '../theme';

interface Session {
  realm: string;
  status: BedrockStatus;
  detail?: string;
  version: string;
  transport: string;
  spawn: SpawnState | null;
  messages: string[];
  /** Le Blade joue-t-il tout seul ? */
  autonomy: boolean;
  /** Ce que la carte connaît : colonnes reçues et blocs annoncés. */
  map: string;
  /** Seed du monde reçue dans `start_game`, pour Chunkbase. */
  seed: string;
  /** Position prédite, rafraîchie à chaque tick de `player_auth_input`. */
  coords: { x: number; y: number; z: number; yaw: number; pitch: number };
  /** Dernières décisions de l'agent, la plus récente en tête. */
  journal: string[];
}

/** Identité complète : la clé et la chaîne signée par Mojang vont ensemble. */
interface Identity {
  keys: KeyPair;
  chain: string[];
  profile: Profile;
  /** Jeton requis par NetherNet ; absent sur un Realm RakNet. */
  multiplayerToken?: string;
  /** Jeton des services Minecraft, pour le signaling NetherNet des Realms. */
  servicesToken?: string;
}

const auth = new MicrosoftAuth();
const realms = new RealmsClient();

export function BedrockScreen({ onOpenDashboard }: { onOpenDashboard?: () => void } = {}) {
  const [account, setAccount] = useState<Account | null>(null);
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [realmList, setRealmList] = useState<Realm[] | null>(null);
  const [realmError, setRealmError] = useState<string | null>(null);
  const [realmStatus, setRealmStatus] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [loadingRealms, setLoadingRealms] = useState(false);
  const [joining, setJoining] = useState<string | null>(null);

  const [session, setSession] = useState<Session | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [orderDraft, setOrderDraft] = useState('');
  const [serverDraft, setServerDraft] = useState('');
  const sessionClient = useRef<BedrockClient | null>(null);
  const sessionAgent = useRef<BedrockAgent | null>(null);
  const deadline = useRef(0);
  const polling = useRef(false);

  useEffect(() => {
    accountStore.load().then(setAccount);
    return accountStore.subscribe(setAccount);
  }, []);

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

  const logout = async () => {
    await accountStore.disconnect();
    setRealmList(null);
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
      setRealmError(failure instanceof Error ? failure.message : 'Realms indisponibles');
    } finally {
      setLoadingRealms(false);
    }
  };

  /**
   * Le Realm vérifie une chaîne signée par Mojang : on présente notre clé au
   * service `multiplayer.minecraft.net` avec un jeton XSTS pris pour lui, puis on
   * ouvre la session RakNet avec cette même clé.
   */
  const identityFor = async (fresh: Account, netherNet = false, legacySignaling = false): Promise<Identity> => {
    const keys = generateKeyPair();
    const xsts = await auth.xstsFor(MULTIPLAYER_RELYING_PARTY, fresh);
    const [chain, servicesToken] = await Promise.all([
      fetchMinecraftChain({
        xstsToken: xsts.token,
        userHash: xsts.userHash || fresh.userHash,
        keys,
      }),
      netherNet
        ? auth
            .bedrockServicesToken(fresh, legacySignaling ? { treatments: ['mc-signaling-usewebsockets'] } : {})
            .catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    // Un compte sans Game Pass reste joignable en RakNet : le jeton NetherNet
    // est optionnel ici, et vérifié seulement si le transport le réclame.
    const multiplayerToken = servicesToken
      ? await auth.signedMultiplayerToken(servicesToken, keys.publicKeyDer).catch(() => undefined)
      : undefined;
    return {
      keys,
      chain,
      multiplayerToken,
      servicesToken,
      profile: { name: fresh.gamertag || 'LeBlade', uuid: randomUuid(), xuid: fresh.xuid },
    };
  };

  const joinRealmGoCore = async (realm: Realm) => {
    if (!account?.refreshToken) return;
    setRealmStatus('Cœur Go : connexion au Realm…');
    try {
      const result = await connectRealmGoCore(account.refreshToken, Number(realm.id));
      setRealmStatus(`Cœur Go : ${result}`);
    } catch (e) {
      setRealmStatus(`Cœur Go : erreur ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const joinRealm = async (realm: Realm) => {
    setRealmError(null);
    setRealmStatus(null);
    setSessionError(null);
    setJoining(realm.id);
    const joinLogs: string[] = [];
    // Le Realm peut être endormi : on affiche son réveil dans la session avant
    // même de créer le client NetherNet.
    setSession({
      realm: realm.name,
      status: 'connecting',
      detail: `Réveil du Realm « ${realm.name} »…`,
      version: '',
      transport: '',
      spawn: null,
      messages: [],
      autonomy: false,
      map: 'aucune zone reçue',
      seed: '',
      journal: [],
      coords: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    });
    const reportJoinLog = (line: string) => {
      joinLogs.push(line);
      setSession((current) =>
        current && current.realm === realm.name
          ? { ...current, journal: [line, ...current.journal].slice(0, 300) }
          : current,
      );
    };
    try {
      for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
      const fresh = await accountStore.fresh();
      const join = await realms.join(fresh, realm, {
        onStatus: setRealmStatus,
        onLog: reportJoinLog,
      });
      setRealmStatus(null);
      setSession((current) =>
        current && current.realm === realm.name
          ? { ...current, detail: 'Realm prêt, connexion en cours…' }
          : current,
      );
      if (join.protocol !== 'DEFAULT') {
        if (!join.networkId) throw new RealmsError('address', 'Realm NetherNet sans identifiant de pair.');
        const identity = await identityFor(fresh, true, join.signalProtocol === 'legacy');
        if (!identity.servicesToken || !identity.multiplayerToken) {
          throw new RealmsError('address', 'Jeton NetherNet incomplet : reconnectez le compte Microsoft.');
        }
        const outcome = await openSession(
          join.networkId,
          0,
          realm.name,
          identity,
          `NetherNet · Realm de ${fresh.gamertag}`,
          {
            networkId: join.networkId,
            signalHost: join.signalHost,
            signalProtocol: join.signalProtocol,
          },
          'realm',
          joinLogs,
        );
        if (outcome.ok) return;
        if (attempt < MAX_CONNECT_ATTEMPTS && isRetryableConnectError(outcome.message ?? '')) {
          reportJoinLog(
            `Canal fermé avant l’entrée en jeu : nouvel essai ${attempt + 1}/${MAX_CONNECT_ATTEMPTS}…`,
          );
          await new Promise((done) => setTimeout(done, retryDelayMs(attempt)));
          continue;
        }
        return;
      }
      const endpoint = parseEndpoint(join.address ?? '');
      // Identité complète même en DEFAULT : le login moderne (>= 800) exige le
      // jeton multiplayer, et un repli NetherNet reste possible si RakNet échoue.
      const identity = await identityFor(fresh, true);
      const outcome = await openSession(
        endpoint.host,
        endpoint.port,
        realm.name,
        identity,
        `Realm de ${fresh.gamertag}`,
        undefined,
        'realm',
        joinLogs,
      );
      if (outcome.ok) return;
      if (attempt < MAX_CONNECT_ATTEMPTS && isRetryableConnectError(outcome.message ?? '')) {
        reportJoinLog(
          `Connexion fermée avant l’entrée en jeu : nouvel essai ${attempt + 1}/${MAX_CONNECT_ATTEMPTS}…`,
        );
        await new Promise((done) => setTimeout(done, retryDelayMs(attempt)));
        continue;
      }
      return;
      }
    } catch (failure) {
      const message =
        failure instanceof RealmsError || failure instanceof AuthError
          ? failure.message
          : failure instanceof Error
            ? failure.message
            : 'Realm injoignable';
      setRealmError(message);
      setSession((current) =>
        current && current.realm === realm.name
          ? {
              ...current,
              status: 'error',
              detail: message,
              journal: [`erreur · ${message}`, ...current.journal].slice(0, 300),
            }
          : current,
      );
    } finally {
      setJoining(null);
      setRealmStatus(null);
    }
  };

  /** Ouvre une vraie session Bedrock (RakNet, login, AES) depuis le téléphone. */
  const openSession = async (
    host: string,
    port: number,
    label: string,
    identity?: Identity,
    note?: string,
    netherNet?: { networkId: string; signalHost?: string; signalProtocol?: 'jsonrpc' | 'legacy' },
    origin: 'server' | 'realm' = 'realm',
    initialJournal: string[] = [],
  ) => {
    const reportError = (message: string) => {
      if (origin === 'server') setServerError(message);
      else setSessionError(message);
    };
    if (Platform.OS === 'web') {
      const message =
        'Le navigateur ne peut pas ouvrir de socket UDP. Utilisez l’app iOS ou Android pour rejoindre un Realm ou un serveur Bedrock.';
      reportError(message);
      return { ok: false, message };
    }
    sessionClient.current?.close('session remplacée');
    sessionClient.current = null;
    if (origin === 'server') setServerError(null);
    else setSessionError(null);

    const state: Session = {
      realm: label,
      status: 'connecting',
      detail: note,
      version: '',
      transport: '',
      spawn: null,
      messages: [],
      autonomy: false,
      map: 'aucune zone reçue',
      seed: '',
      journal: [...initialJournal],
      coords: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    };
    const publish = () => {
      if (client) {
        state.coords = {
          x: client.world.position.x,
          y: client.world.position.y,
          z: client.world.position.z,
          yaw: client.world.yaw,
          pitch: client.world.pitch,
        };
      }
      const stats = client?.mapStats;
      if (stats) {
        state.map = `${stats.chunks} zone(s) · ${stats.blocks} bloc(s) annoncés`;
        if (stats.errors > 0) state.map += ` · ${stats.errors} illisible(s)`;
      }
      state.seed = client?.seedText ?? '';
      state.transport = client?.transport ?? '';
      setSession({ ...state, messages: [...state.messages], journal: [...state.journal] });
    };

    const startAgent = () => {
      if (!sessionAgent.current) {
        const options: BedrockAgentOptions = {
          client,
          onLog: (entry) => {
            if (entry.kind === 'info') return;
            state.journal = [`${entry.kind} · ${entry.text}`, ...state.journal].slice(0, 300);
            publish();
          },
        };
        sessionAgent.current = new BedrockAgent(options);
      }
      state.autonomy = true;
      sessionAgent.current.start();
      publish();
    };

    const client = new BedrockClient();
    bedrockLive.attach(client);
    // Issue de la tentative : spawn (entrée en jeu) ou première erreur.
    // C'est elle qui décide d'un éventuel nouvel essai automatique.
    let settle: (outcome: { ok: boolean; message?: string }) => void = () => undefined;
    const outcome = new Promise<{ ok: boolean; message?: string }>((resolve) => {
      settle = resolve;
    });
    client.onStatus = (status: BedrockStatus, detail?: string) => {
      state.status = status;
      if (detail !== undefined) state.detail = detail;
      if (origin === 'server' && status === 'error' && detail) setServerError(detail);
      publish();
    };
    client.onSpawn = (spawn: SpawnState) => {
      settle({ ok: true });
      state.spawn = spawn;
      publish();
      // L'agent attend le spawn : sa position avant `start_game` est fictive.
      startAgent();
    };
    client.onMove = ({ position, yaw, pitch }) => {
      state.coords = { x: position.x, y: position.y, z: position.z, yaw, pitch };
      publish();
      // Le HUD écoute `bedrockLive` : il voit le déplacement au tick près.
      bedrockLive.notify();
    };
    client.onChat = (message: string) => {
      state.messages = [...state.messages.slice(-60), message];
      publish();
      // Un ordre écrit dans le chat est exécuté tel quel par l'agent.
      sessionAgent.current?.hear(message);
    };
    client.onLog = (message: string) => {
      state.journal = [message, ...state.journal].slice(0, 300);
      publish();
    };
    client.onError = (failure: Error) => {
      settle({ ok: false, message: failure.message });
      sessionAgent.current?.stop();
      sessionAgent.current = null;
      state.autonomy = false;
      state.status = 'error';
      state.detail = failure.message;
      state.journal = [`erreur · ${failure.message}`, ...state.journal].slice(0, 300);
      if (origin === 'server') setServerError(failure.message);
      publish();
    };
    client.onDisconnect = (message: string) => {
      settle({ ok: false, message });
      sessionAgent.current?.stop();
      sessionAgent.current = null;
      state.autonomy = false;
      state.status = 'closed';
      state.detail = message;
      state.journal = [`fermeture · ${message}`, ...state.journal].slice(0, 300);
      if (origin === 'server') setServerError(message);
      publish();
    };
    sessionClient.current = client;
    publish();

    try {
      await client.connect({
        host,
        port,
        serverLabel: label,
        transport: netherNet ? 'nethernet' : 'auto',
        protocolVersion: netherNet ? LATEST_PROTOCOL_VERSION : undefined,
        netherNet:
          netherNet && identity?.servicesToken
            ? {
                signaling: 'services',
                networkId: netherNet.networkId,
                mcToken: identity.servicesToken,
                signalHost: netherNet.signalHost,
                signalProtocol: netherNet.signalProtocol,
              }
            : undefined,
        profile: identity?.profile ?? { name: 'LeBlade', uuid: randomUuid() },
        keys: identity?.keys,
        chain: identity?.chain,
        identity: identity?.multiplayerToken
          ? { token: identity.multiplayerToken, privateKey: identity.keys.privateKey, domain: NETHERNET_IDP_DOMAIN }
          : undefined,
        onServerKey: async (fingerprint, origin) => {
          const key = 'technoblade:nethernet-pins:v1';
          let pins: Record<string, string> = {};
          try {
            pins = JSON.parse((await AsyncStorage.getItem(key)) ?? '{}');
          } catch {
            pins = {};
          }
          if (pins[origin] === fingerprint) return true;
          const accepted = await new Promise<boolean>((resolve) => {
            Alert.alert(
              'Serveur NetherNet',
              `${origin}\n\nEmpreinte de la clé du serveur :\n${fingerprint}\n\nNe faites confiance qu’à un serveur que vous connaissez.`,
              [
                { text: 'Annuler', style: 'cancel', onPress: () => resolve(false) },
                { text: 'Faire confiance', onPress: () => resolve(true) },
              ],
              { cancelable: false },
            );
          });
          if (accepted) {
            pins[origin] = fingerprint;
            await AsyncStorage.setItem(key, JSON.stringify(pins));
          }
          return accepted;
        },
        deviceOS: Platform.OS === 'android' ? 1 : Platform.OS === 'ios' ? 2 : 7,
      });
      state.version = client.version;
      publish();
    } catch (failure) {
      client.close('connexion échouée');
      state.status = 'error';
      state.detail = failure instanceof Error ? failure.message : 'connexion impossible';
      publish();
      reportError(state.detail);
      settle({ ok: false, message: state.detail });
    }
    return outcome;
  };

  const openManualServer = async () => {
    setServerError(null);
    const trimmed = serverDraft.trim();
    const endpoint = parseEndpoint(trimmed);
    if (!trimmed || !endpoint.host || !Number.isInteger(endpoint.port) || endpoint.port <= 0 || endpoint.port > 65535) {
      setServerError('Adresse attendue au format hôte:port (ex. 192.168.1.20:19132)');
      return;
    }
    for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
      let identity: Identity | undefined;
      let identityError: string | undefined;
      if (account) {
        try {
          const fresh = await accountStore.fresh();
          identity = await identityFor(fresh, true);
        } catch (failure) {
          identityError = failure instanceof Error ? failure.message : 'identité NetherNet indisponible';
        }
      }
      const outcome = await openSession(
        endpoint.host,
        endpoint.port,
        `${endpoint.host}:${endpoint.port}`,
        identity,
        identityError ? `NetherNet indisponible : ${identityError}` : undefined,
        undefined,
        'server',
      );
      if (outcome.ok) return;
      if (attempt < MAX_CONNECT_ATTEMPTS && isRetryableConnectError(outcome.message ?? '')) {
        setServerError(
          `Canal fermé avant l’entrée en jeu : nouvel essai ${attempt + 1}/${MAX_CONNECT_ATTEMPTS}…`,
        );
        await new Promise((done) => setTimeout(done, retryDelayMs(attempt)));
        continue;
      }
      return;
    }
  };

  const reportChatError = (message: string) => {
    const line = `chat · ${message}`;
    setSessionError(message);
    setSession((current) =>
      current ? { ...current, journal: [line, ...current.journal].slice(0, 300) } : current
    );
  };

  const sendChat = () => {
    try {
      const message = chatDraft.trim();
      if (!message) return;
      const client = sessionClient.current;
      if (!client) {
        reportChatError('aucune session ouverte');
        return;
      }
      if (client.status !== 'playing') {
        reportChatError(`session « ${client.status} » : attendez l’apparition en jeu`);
        return;
      }
      client.sendChat(message);
      setChatDraft('');
    } catch (failure) {
      reportChatError(failure instanceof Error ? failure.message : 'envoi du message impossible');
    }
  };

  const sendOrder = (text: string) => {
    const order = text.trim();
    const agent = sessionAgent.current;
    if (!order || !agent) return;
    // Un ordre explicite prend immédiatement la main sur « Laisser jouer »,
    // même si l'agent avait été mis en pause.
    if (!agent.isRunning) agent.start();
    agent.setAutonomy(false);
    agent.hear(order);
    setSession((current) =>
      current
        ? { ...current, autonomy: false, journal: [`ordre · ${order}`, ...current.journal].slice(0, 300) }
        : current
    );
    setOrderDraft('');
  };

  const toggleAutonomy = () => {
    const agent = sessionAgent.current;
    const client = sessionClient.current;
    if (!agent || !client) return;
    if (agent.isRunning) {
      agent.stop();
      setSession((current) => (current ? { ...current, autonomy: false } : current));
      return;
    }
    agent.setAutonomy(true);
    agent.start();
    setSession((current) => (current ? { ...current, autonomy: true } : current));
  };

  const leaveSession = () => {
    sessionAgent.current?.stop();
    sessionAgent.current = null;
    const client = sessionClient.current;
    sessionClient.current?.close('départ volontaire');
    sessionClient.current = null;
    bedrockLive.detach(client ?? undefined);
    setSession(null);
    setSessionError(null);
  };

  const openChunkbase = async (fullMap = false) => {
    setSessionError(null);
    const client = sessionClient.current;
    const url = fullMap ? client?.chunkbaseMapUrl() : client?.chunkbaseUrl();
    if (!url) {
      setSessionError("Seed inconnue : le serveur ne l'a pas encore envoyée (ou la cache).");
      return;
    }
    await Linking.openURL(url).catch(() => setSessionError('Impossible d’ouvrir le navigateur.'));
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
          <SectionTitle>Realm Bedrock</SectionTitle>
          <Button title="Charger" variant="secondary" loading={loadingRealms} disabled={!account} onPress={loadRealms} />
        </View>
        <Body muted>
          Les Realms liés au compte Microsoft. La même identité signe la session Bedrock ;
          aucun mot de passe ne transite par l'application.
        </Body>
        {!account ? <Body muted>Connectez d’abord un compte Microsoft.</Body> : null}
        {realmList?.length === 0 ? <Body muted>Aucun Realm sur ce compte.</Body> : null}
        {realmList?.map((realm) => (
          <View key={realm.id} style={styles.realm}>
            <View style={{ flex: 1 }}>
              <Text style={styles.realmName}>{realm.name}</Text>
              <Text style={styles.realmMeta}>
                {realm.state} · {realm.playerCount}/{realm.maxPlayers}
              </Text>
            </View>
            <Pressable
              onPress={() => void joinRealmGoCore(realm)}
              disabled={!account?.refreshToken}
              style={[styles.playButton, !account?.refreshToken && { opacity: 0.4 }]}
            >
              <Text style={styles.playText}>Cœur Go</Text>
            </Pressable>
            <Pressable
              onPress={() => joinRealm(realm)}
              disabled={!RealmsClient.isJoinable(realm) || joining !== null}
              style={[
                styles.playButton,
                (!RealmsClient.isJoinable(realm) || joining !== null) && { opacity: 0.4 },
              ]}
            >
              <Text style={styles.playText}>{joining === realm.id ? '…' : 'Jouer'}</Text>
            </Pressable>
          </View>
        ))}
        {realmStatus ? <Body muted>{realmStatus}</Body> : null}
        <ErrorText>{realmError}</ErrorText>
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Serveur Bedrock</SectionTitle>
          <Badge label="direct" tone="neutral" />
        </View>
        <Body muted>
          Connexion directe à une adresse hôte:port : LAN, serveur dédié ou monde hors ligne.
          Le transport est détecté automatiquement : RakNet (UDP) ou NetherNet (WebRTC,
          Bedrock 26.60+). NetherNet demande un compte Microsoft pour signer l’identité.
          Sur Aternos, le port 19132 est forcé en RakNet : démarrez le serveur avant de vous connecter.
        </Body>
        <View style={styles.serverRow}>
          <Field label="Adresse du serveur" value={serverDraft} onChangeText={setServerDraft} placeholder="192.168.1.20:19132 ou mon-serveur.aternos.me:19132" />
          <Button title="Se connecter" variant="secondary" onPress={openManualServer} />
        </View>
        <ErrorText>{serverError}</ErrorText>
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Session Bedrock</SectionTitle>
          <Badge
            label={session ? session.status : 'aucune'}
            tone={session?.status === 'playing' ? 'success' : session?.status === 'error' ? 'danger' : session ? 'accent' : 'neutral'}
          />
        </View>
        {session ? (
          <View style={styles.probeBox}>
            <Text style={styles.probeTitle}>Session · {session.realm}</Text>
            <Text style={styles.probeLine}>
              {session.transport ? `${session.transport === 'raknet' ? 'RakNet' : 'NetherNet'} · ` : ''}
              {session.version ? `${session.version} · ` : ''}
              {session.spawn
                ? `en jeu (${session.spawn.gamemode}) · x ${session.coords.x.toFixed(1)} y ${session.coords.y.toFixed(1)} z ${session.coords.z.toFixed(1)} · yaw ${session.coords.yaw.toFixed(1)}°`
                : 'hors du monde'}
            </Text>
            {session.detail ? <Text style={styles.probeHint}>{session.detail}</Text> : null}
            <Text style={styles.probeHint}>Carte : {session.map}</Text>
            <Text style={styles.probeHint}>
              Seed : {session.seed ? session.seed.slice(0, 24) : 'pas encore reçue'}
            </Text>
            <Button
              title={session.autonomy ? 'Reprendre la main' : 'Laisser jouer le Blade'}
              variant={session.autonomy ? 'secondary' : 'primary'}
              onPress={toggleAutonomy}
            />
            {onOpenDashboard ? (
              <Button title="Ouvrir le HUD en direct" variant="secondary" onPress={onOpenDashboard} />
            ) : null}
            <View style={styles.orderRow}>
              <Pressable style={styles.orderChip} onPress={() => sendOrder('duel 20 cps')}>
                <Text style={styles.orderChipText}>Duel PvP (20 CPS)</Text>
              </Pressable>
              <Pressable style={styles.orderChip} onPress={() => sendOrder('grimpe')}>
                <Text style={styles.orderChipText}>Grimper</Text>
              </Pressable>
              <Pressable style={styles.orderChip} onPress={() => sendOrder('stronghold')}>
                <Text style={styles.orderChipText}>Stronghold</Text>
              </Pressable>
              <Pressable style={styles.orderChip} onPress={() => openChunkbase(false)}>
                <Text style={styles.orderChipText}>Strongholds Chunkbase</Text>
              </Pressable>
              <Pressable style={styles.orderChip} onPress={() => openChunkbase(true)}>
                <Text style={styles.orderChipText}>Carte complète</Text>
              </Pressable>
            </View>
            {session.journal.length ? (
              <>
                <Text style={styles.probeHint}>{session.journal.slice(0, 5).join('\n')}</Text>
                <Button
                  title="Partager tout le journal"
                  onPress={() =>
                    void Share.share({
                      title: 'Journal Technoblade',
                      message: [...session.journal].reverse().join('\n'),
                    })
                  }
                />
              </>
            ) : null}
            {session.messages.length ? (
              <Text style={styles.probeLine}>{session.messages.slice(-4).join('\n')}</Text>
            ) : (
              <Text style={styles.probeHint}>Aucun message reçu pour l’instant.</Text>
            )}
            <View style={styles.serverRow}>
              <Field
                label="Donner un ordre"
                value={orderDraft}
                onChangeText={setOrderDraft}
                placeholder="mine du fer, coupe du bois, va au nord…"
              />
              <Button title="Ordonner" variant="primary" onPress={() => sendOrder(orderDraft)} />
              <View style={styles.orderRow}>
                {['Coupe du bois', 'Mine du fer', 'Viens', 'Stop'].map((label) => (
                  <Pressable key={label} style={styles.orderChip} onPress={() => sendOrder(label)}>
                    <Text style={styles.orderChipText}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={styles.serverRow}>
              <Field label="Parler au nom du Blade" value={chatDraft} onChangeText={setChatDraft} placeholder="gg" />
              <Button title="Envoyer" variant="secondary" onPress={sendChat} />
            </View>
            <Button title="Quitter la session" variant="danger" onPress={leaveSession} />
          </View>
        ) : (
          <Body muted>
            Aucune session ouverte. Choisissez un Realm ou un serveur : la session, le HUD et l'agent
            partageront la même connexion.
          </Body>
        )}
        <ErrorText>{sessionError}</ErrorText>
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
  orderRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  orderChip: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
  },
  orderChipText: { color: colors.text, fontSize: 12, fontWeight: '600' },
});
