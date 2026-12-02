import React, { useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LiveSnapshot, bedrockLive } from '../bedrock/live';
import { Badge, Body, Button, Card, SectionTitle } from '../components/ui';
import { colors, radius, spacing } from '../theme';

const HEALTH_MAX = 20;
const FOOD_MAX = 20;

const STATUS_LABEL: Record<string, string> = {
  idle: 'aucune session',
  connecting: 'connexion…',
  network_settings: 'négociation…',
  login_sent: 'login…',
  encrypted: 'chiffrement…',
  logged_in: 'connecté',
  playing: 'en jeu',
  closed: 'session fermée',
  error: 'erreur'
};

/**
 * HUD séparé de la page « Partie » : il lit la télémétrie de la session
 * Bedrock en cours sans posséder le client réseau.
 */
export function DashboardScreen() {
  const [snapshot, setSnapshot] = useState<LiveSnapshot>(() => bedrockLive.snapshot());

  useEffect(() => {
    const update = () => setSnapshot(bedrockLive.snapshot());
    update();
    const timer = setInterval(update, 250);
    const unsubscribe = bedrockLive.subscribe(update);
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  }, []);

  const attached = snapshot.attached;
  const live = attached && snapshot.status === 'playing';
  const health = live ? Math.max(0, Math.min(HEALTH_MAX, snapshot.health)) : 0;
  const food = live ? Math.max(0, Math.min(FOOD_MAX, snapshot.food)) : 0;
  const healthColor = health > 12 ? colors.success : health > 6 ? colors.warning : colors.danger;

  const openChunkbase = (fullMap = false) => {
    const client = bedrockLive.current;
    const url = client ? (fullMap ? client.chunkbaseMapUrl() : client.chunkbaseUrl()) : null;
    if (url) void Linking.openURL(url);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>Dashboard en direct</SectionTitle>
          <Badge
            label={STATUS_LABEL[snapshot.status] ?? snapshot.status}
            tone={snapshot.status === 'playing' ? 'success' : snapshot.status === 'error' ? 'danger' : 'neutral'}
          />
        </View>
        <Body muted>
          Vie, faim et coordonnées sont lues dans les paquets Bedrock de la session. Le HUD ne
          remplace pas la page Partie : il ne prend jamais la main sur le client.
        </Body>
        {!snapshot.attached ? (
          <Text style={styles.empty}>
            Aucune session active. Ouvre Bedrock, rejoins un monde, puis reviens ici : le HUD suivra
            la même session sans la couper.
          </Text>
        ) : !live ? (
          <Text style={styles.empty}>
            Session attachée, en attente du monde : les jauges deviennent réelles à l'entrée en jeu.
          </Text>
        ) : null}
        {snapshot.seed ? (
          <Text style={styles.hint}>Seed : {snapshot.seed.slice(0, 24)}</Text>
        ) : null}
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>État du Blade</SectionTitle>
          <View style={styles.badges}>
            {snapshot.players.some((player) => player.visible) ? <Badge label="joueur en vue" tone="danger" /> : null}
            {snapshot.combat ? <Badge label="PvP" tone="danger" /> : null}
            {snapshot.shield ? <Badge label="bouclier" tone="accent" /> : null}
            {snapshot.bow ? <Badge label="arc" tone="warning" /> : null}
            {snapshot.falling ? <Badge label="chute" tone="danger" /> : null}
            {snapshot.mlg ? <Badge label="MLG eau" tone="success" /> : null}
            {snapshot.cobweb ? <Badge label="toile" tone="danger" /> : null}
          </View>
        </View>

        <Meter
          label="Vie"
          value={health}
          max={HEALTH_MAX}
          color={healthColor}
          right={live ? `${format(health)} / ${HEALTH_MAX} · ${format(health / 2)} cœurs` : '—'}
        />
        <Meter
          label="Faim"
          value={food}
          max={FOOD_MAX}
          color="#D98C2B"
          right={live ? `${format(food)} / ${FOOD_MAX}` : '—'}
        />

        <View style={styles.coords}>
          <Coordinate label="X" value={live ? snapshot.position.x : Number.NaN} />
          <Coordinate label="Y" value={live ? snapshot.position.y : Number.NaN} />
          <Coordinate label="Z" value={live ? snapshot.position.z : Number.NaN} />
          <Coordinate label="Yaw" value={live ? snapshot.yaw : Number.NaN} />
        </View>
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Joueurs vus</SectionTitle>
          <Badge label={String(snapshot.players.length)} tone={snapshot.players.length > 0 ? 'accent' : 'neutral'} />
        </View>
        {snapshot.players.length === 0 ? (
          <Body muted>Aucun joueur connu par le client pour l’instant.</Body>
        ) : (
          snapshot.players.map((player) => (
            <View key={player.id} style={styles.player}>
              <View style={styles.row}>
                <Text style={styles.playerName}>{player.name}</Text>
                <View style={styles.badges}>
                  {player.distance <= 24 ? <Badge label="portée PvP" tone="danger" /> : null}
                  <Badge label={player.visible ? 'en vue' : 'hors vue'} tone={player.visible ? 'success' : 'neutral'} />
                </View>
              </View>
              <Text style={styles.playerCoords}>
                X {format(player.position.x)} · Y {format(player.position.y)} · Z {format(player.position.z)}
              </Text>
              <Text style={styles.hint}>À {format(player.distance)} blocs</Text>
            </View>
          ))
        )}
      </Card>

      <Card>
        <SectionTitle>Chunkbase</SectionTitle>
        <Body muted>
          Liens externes calculés depuis la seed : strongholds et carte complète. L'application ne
          contacte jamais Chunkbase elle-même ; le navigateur s'en charge.
        </Body>
        {snapshot.seed ? (
          <View style={styles.actions}>
            <Button title="Strongholds" onPress={() => openChunkbase(false)} />
            <Button title="Carte complète" variant="secondary" onPress={() => openChunkbase(true)} />
          </View>
        ) : (
          <Body muted>La seed arrive avec le monde ; les liens s'activeront à ce moment-là.</Body>
        )}
      </Card>
    </ScrollView>
  );
}

function Meter({
  label,
  value,
  max,
  color,
  right
}: {
  label: string;
  value: number;
  max: number;
  color: string;
  right: string;
}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <View style={styles.meter}>
      <View style={styles.row}>
        <Text style={styles.meterLabel}>{label}</Text>
        <Text style={styles.meterValue}>{right}</Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${ratio * 100}%`, backgroundColor: color }]} />
      </View>
    </View>
  );
}

function Coordinate({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.coordinate}>
      <Text style={styles.coordinateLabel}>{label}</Text>
      <Text style={styles.coordinateValue}>{format(value)}</Text>
    </View>
  );
}

function format(value: number): string {
  return Number.isFinite(value) ? value.toFixed(1) : '—';
}

const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, justifyContent: 'flex-end' },
  empty: { color: colors.text, fontSize: 14, lineHeight: 20 },
  hint: { color: colors.muted, fontSize: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  meter: { gap: spacing.xs },
  meterLabel: { color: colors.text, fontSize: 14, fontWeight: '600' },
  meterValue: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  track: {
    height: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden'
  },
  fill: { height: '100%', borderRadius: radius.sm },
  coords: { flexDirection: 'row', gap: spacing.sm },
  coordinate: {
    flex: 1,
    padding: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: 2
  },
  coordinateLabel: { color: colors.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.8 },
  coordinateValue: { color: colors.text, fontSize: 16, fontWeight: '700', fontFamily: mono, fontVariant: ['tabular-nums'] },
  player: {
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border
  },
  playerName: { color: colors.text, fontSize: 15, fontWeight: '600' },
  playerCoords: { color: colors.text, fontSize: 13, fontFamily: mono }
});
