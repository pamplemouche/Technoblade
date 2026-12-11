import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Badge, Body, Button, Card, Field, SectionTitle } from '../components/ui';
import { LocalSession, SessionSnapshot } from '../device/session';
import { SUPPORTED_VERSIONS } from '../mc/protocol';
import { colors, radius, spacing } from '../theme';

const stateTone: Record<SessionSnapshot['state'], 'neutral' | 'accent' | 'success' | 'danger'> = {
  idle: 'neutral',
  connecting: 'accent',
  playing: 'success',
  failed: 'danger',
};

const stateLabel: Record<SessionSnapshot['state'], string> = {
  idle: 'à l’arrêt',
  connecting: 'connexion…',
  playing: 'en jeu',
  failed: 'échec',
};

const kindColor: Record<string, string> = {
  action: colors.text,
  chat: '#9AD1FF',
  info: colors.muted,
  error: colors.danger
};

export function PlayScreen({ session, snapshot }: { session: LocalSession; snapshot: SessionSnapshot }) {
  const [draft, setDraft] = useState(snapshot.config);
  const busy = snapshot.state === 'connecting' || snapshot.state === 'playing';
  const editing = !busy;

  const applyAndStart = async () => {
    await session.updateConfig({
      host: draft.host.trim(),
      port: Number(draft.port) || 25565,
      username: draft.username.trim() || 'TechnoBlade',
      version: draft.version,
      online: draft.online
    });
    await session.start();
  };

  const journal = snapshot.journal.slice(-40).reverse();

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>Partie</SectionTitle>
          <Badge label={stateLabel[snapshot.state]} tone={stateTone[snapshot.state]} />
        </View>
        <Body muted>
          Ce bot tourne sur cet appareil et se connecte directement à votre serveur Minecraft
          Java, y compris en online-mode=true avec votre compte Microsoft. Pour un Realm
          Bedrock, passez par l’onglet Bedrock.
        </Body>

        <View style={styles.inline}>
          <View style={{ flex: 2 }}>
            <Field
              label="Adresse"
              value={draft.host}
              editable={editing}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(host) => setDraft({ ...draft, host })}
              placeholder="192.168.1.10"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              label="Port"
              value={String(draft.port)}
              editable={editing}
              keyboardType="number-pad"
              onChangeText={(port) => setDraft({ ...draft, port: Number(port.replace(/\D/g, '')) || 0 })}
            />
          </View>
        </View>

        <View style={{ gap: spacing.xs }}>
          <Text style={styles.label}>Mode de connexion</Text>
          <View style={styles.chips}>
            <Pressable
              disabled={!editing}
              onPress={() => setDraft({ ...draft, online: true })}
              style={[styles.chip, draft.online && styles.chipActive, !editing && { opacity: 0.5 }]}
            >
              <Text style={[styles.chipText, draft.online && styles.chipTextActive]}>
                En ligne (online-mode=true)
              </Text>
            </Pressable>
            <Pressable
              disabled={!editing}
              onPress={() => setDraft({ ...draft, online: false })}
              style={[styles.chip, !draft.online && styles.chipActive, !editing && { opacity: 0.5 }]}
            >
              <Text style={[styles.chipText, !draft.online && styles.chipTextActive]}>
                Hors ligne (online-mode=false)
              </Text>
            </Pressable>
          </View>
          {draft.online ? (
            <Body muted>
              Le compte Microsoft connecté (onglet Bedrock) et son profil Java officiel sont
              utilisés : le pseudo ci-dessous est ignoré.
            </Body>
          ) : null}
        </View>

        <Field
          label="Pseudo en jeu"
          value={draft.username}
          editable={editing && !draft.online}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(username) => setDraft({ ...draft, username })}
        />

        <View style={{ gap: spacing.xs }}>
          <Text style={styles.label}>Version</Text>
          <View style={styles.chips}>
            {SUPPORTED_VERSIONS.map((version) => {
              const active = draft.version === version;
              return (
                <Pressable
                  key={version}
                  disabled={!editing}
                  onPress={() => setDraft({ ...draft, version })}
                  style={[styles.chip, active && styles.chipActive, !editing && { opacity: 0.5 }]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{version}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {busy ? (
          <Button title="Arrêter le bot" variant="danger" onPress={() => session.stop()} />
        ) : (
          <Button title="Lancer le bot sur cet appareil" onPress={applyAndStart} />
        )}
        {snapshot.message ? <Text style={styles.error}>{snapshot.message}</Text> : null}
      </Card>

      <Card>
        <View style={styles.row}>
          <SectionTitle>Tableau de bord</SectionTitle>
          <Text style={styles.mono}>❤ {Math.round(snapshot.health)} · 🍗 {Math.round(snapshot.food)}</Text>
        </View>
        <Body muted>
          Action : {snapshot.action}
          {snapshot.position
            ? ` · position ${snapshot.position.x.toFixed(1)}, ${snapshot.position.y.toFixed(1)}, ${snapshot.position.z.toFixed(1)}`
            : ''}
        </Body>
        <View style={styles.orders}>
          <Button title="Marcher" variant="secondary" disabled={!busy} onPress={() => session.order('walk')} />
          <Button title="Miner" variant="secondary" disabled={!busy} onPress={() => session.order('dig')} />
          <Button title="Attendre" variant="secondary" disabled={!busy} onPress={() => session.order('wait')} />
        </View>
      </Card>

      <Card>
        <SectionTitle>Journal</SectionTitle>
        {journal.length === 0 ? <Body muted>Rien pour l’instant.</Body> : null}
        {journal.map((entry, index) => (
          <Text key={`${entry.at}-${index}`} style={[styles.logLine, { color: kindColor[entry.kind] ?? colors.text }]}>
            {new Date(entry.at).toLocaleTimeString('fr-FR')} · {entry.text}
          </Text>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  inline: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-end' },
  label: { color: colors.muted, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  chips: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt
  },
  chipActive: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  chipText: { color: colors.muted, fontSize: 13 },
  chipTextActive: { color: '#F0A8A4', fontWeight: '600' },
  orders: { flexDirection: 'row', gap: spacing.sm },
  mono: { color: colors.text, fontSize: 13 },
  logLine: { fontSize: 12, lineHeight: 18 },
  error: { color: colors.danger, fontSize: 13 }
});
