import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Badge, Body, Button, Card, Field, SectionTitle } from '../components/ui';
import { backgroundSupported, startBackgroundSession, stopBackgroundSession } from '../device/background';
import { LocalSession, SessionSnapshot } from '../device/session';
import { colors, spacing } from '../theme';

export function DeviceScreen({ session, snapshot }: { session: LocalSession; snapshot: SessionSnapshot }) {
  const [name, setName] = useState(snapshot.config.name);
  const [background, setBackground] = useState<{ keepAwake: boolean; audioLoop: boolean } | null>(null);

  const toggleBackground = async (enabled: boolean) => {
    await session.updateConfig({ background: enabled });
    if (enabled) {
      const status = await startBackgroundSession();
      setBackground({ keepAwake: status.keepAwake, audioLoop: status.audioLoop });
    } else {
      await stopBackgroundSession();
      setBackground(null);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <View style={styles.row}>
          <SectionTitle>Cet appareil</SectionTitle>
          <Badge label="instance locale" tone="accent" />
        </View>
        <Body muted>
          Chaque installation possède son identifiant et son journal. Deux téléphones lancent donc
          deux bots différents, chacun chez lui.
        </Body>
        <Text style={styles.mono}>{snapshot.config.id}</Text>
        <Field
          label="Nom de l’instance"
          value={name}
          onChangeText={setName}
          onBlur={() => session.updateConfig({ name: name.trim() || 'Mon Technoblade' })}
        />
      </Card>

      <Card>
        <SectionTitle>Maintien en vie</SectionTitle>
        <Body muted>
          Empêche l’écran de s’éteindre et garde le processus actif en arrière-plan (boucle audio de
          silence). iOS suspend sinon les sockets : sans ce maintien, la session meurt quand
          l’application passe en arrière-plan.
        </Body>
        <Button
          title={snapshot.config.background ? 'Désactiver le maintien' : 'Activer le maintien'}
          variant={snapshot.config.background ? 'danger' : 'secondary'}
          onPress={() => toggleBackground(!snapshot.config.background)}
        />
        {!backgroundSupported ? <Text style={styles.hint}>Disponible sur iOS et Android uniquement.</Text> : null}
        {background ? (
          <Text style={styles.hint}>
            Écran : {background.keepAwake ? 'maintenu' : 'non'} · Audio : {background.audioLoop ? 'actif' : 'non'}
          </Text>
        ) : null}
      </Card>

      <Card>
        <SectionTitle>Limites et fair-play</SectionTitle>
        <Body muted>
          Serveurs Java : mode en ligne pour les serveurs `online-mode=true` (compte Microsoft
          possédant Java Edition), mode hors-ligne pour les vôtres (`online-mode=false`).
          Realms Bedrock : connectez le compte Microsoft dans l’onglet Bedrock.
          Technoblade est une personne réelle ; ce projet est un hommage de fan, sans affiliation
          avec lui, sa famille, Mojang ou Microsoft.
        </Body>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  mono: { color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  hint: { color: colors.muted, fontSize: 12 }
});
