import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { knowledgeSize } from '../brain';
import { Body, Button, Card, Field, SectionTitle } from '../components/ui';
import { LocalSession } from '../device/session';
import { colors, radius, spacing } from '../theme';

const SAMPLES = [
  'Comment fabriquer une pioche en pierre ?',
  'À quelle couche trouve-t-on le diamant ?',
  'Combien de blocs un piston pousse-t-il ?',
  'Comment vaincre le dragon de l’End ?'
];

export function MindScreen({ session, parameters }: { session: LocalSession; parameters: number }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);

  const ask = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setQuestion(trimmed);
    setAnswer(session.ask(trimmed));
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <SectionTitle>Esprit embarqué</SectionTitle>
        <Body muted>
          {parameters.toLocaleString('fr-FR')} paramètres de réseau et {knowledgeSize()} fiches de wiki
          sont dans l’application. Aucune requête ne part sur Internet : les réponses sont calculées
          sur le téléphone.
        </Body>
        <Field
          label="Ta question"
          value={question}
          onChangeText={setQuestion}
          placeholder="Comment faire une ferme à fer ?"
          autoCapitalize="sentences"
          onSubmitEditing={() => ask(question)}
          returnKeyType="send"
        />
        <Button title="Demander" onPress={() => ask(question)} />
        {answer ? (
          <View style={styles.answer}>
            <Text style={styles.answerLabel}>Le Blade</Text>
            <Text style={styles.answerText}>{answer}</Text>
          </View>
        ) : null}
      </Card>

      <Card>
        <SectionTitle>Questions d’exemple</SectionTitle>
        <View style={styles.chips}>
          {SAMPLES.map((sample) => (
            <Pressable key={sample} onPress={() => ask(sample)} style={styles.chip}>
              <Text style={styles.chipText}>{sample}</Text>
            </Pressable>
          ))}
        </View>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  answer: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: spacing.xs
  },
  answerLabel: { color: colors.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6 },
  answerText: { color: colors.text, fontSize: 15, lineHeight: 22 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt
  },
  chipText: { color: colors.text, fontSize: 13 }
});
