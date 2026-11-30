import React, { useCallback, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ApiError, Instruction, TechnoClient } from '../api';
import { Badge, Body, Button, Card, ErrorText, Field, SectionTitle } from '../components/ui';
import { colors, radius, spacing } from '../theme';

interface Message {
  id: string;
  mine: boolean;
  text: string;
  source?: Instruction['source'];
  citations?: string[];
}

const sourceLabel: Record<Instruction['source'], { label: string; tone: 'success' | 'accent' | 'neutral' }> = {
  knowledge: { label: 'wiki', tone: 'success' },
  model: { label: 'réseau', tone: 'accent' },
  fallback: { label: 'repli', tone: 'neutral' },
};

export function InstructionsScreen({ client }: { client: TechnoClient }) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      mine: false,
      text: "Technoblade, version française. Demande-moi une recette, une couche de minerai ou un ordre pour le bot.",
    },
  ]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<ScrollView>(null);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    setError(null);
    setBusy(true);
    setMessages((current) => [...current, { id: `me-${Date.now()}`, mine: true, text }]);
    try {
      const answer = await client.ask(text);
      setMessages((current) => [
        ...current,
        {
          id: `bot-${Date.now()}`,
          mine: false,
          text: answer.text,
          source: answer.source,
          citations: answer.citations,
        },
      ]);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Réponse illisible');
    } finally {
      setBusy(false);
      requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }));
    }
  }, [busy, client, draft]);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
    >
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.messages}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {messages.map((message) => (
          <View
            key={message.id}
            style={[styles.bubble, message.mine ? styles.mine : styles.theirs]}
          >
            <Text style={styles.bubbleText}>{message.text}</Text>
            {message.source ? (
              <View style={styles.meta}>
                <Badge label={sourceLabel[message.source].label} tone={sourceLabel[message.source].tone} />
                {message.citations?.length ? (
                  <Text style={styles.citations}>{message.citations.join(' · ')}</Text>
                ) : null}
              </View>
            ) : null}
          </View>
        ))}
        {busy ? <Text style={styles.typing}>TechnoBlade réfléchit…</Text> : null}
        <ErrorText>{error}</ErrorText>
      </ScrollView>

      <View style={styles.composer}>
        <Field
          value={draft}
          onChangeText={setDraft}
          placeholder="Donne une instruction ou pose une question"
          onSubmitEditing={send}
          returnKeyType="send"
          editable={!busy}
          style={{ flex: 1 }}
        />
        <Button title="Envoyer" onPress={send} disabled={!draft.trim()} loading={busy} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  messages: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: spacing.xl,
  },
  bubble: {
    maxWidth: '88%',
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  mine: {
    alignSelf: 'flex-end',
    backgroundColor: colors.accent,
  },
  theirs: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  bubbleText: { color: colors.text, fontSize: 15, lineHeight: 21 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  citations: { color: colors.muted, fontSize: 11, flexShrink: 1 },
  typing: { color: colors.muted, fontStyle: 'italic', paddingHorizontal: spacing.sm },
  composer: {
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'flex-end',
  },
});

export function InstructionsHint() {
  return (
    <Card>
      <SectionTitle>Comment ça marche</SectionTitle>
      <Body muted>
        Les questions fermées (recette, couche, culture) sont répondues depuis le wiki
        indexé. Le réseau de neurones prend le relais pour la forme des phrases et les
        réponses libres. Un badge indique toujours la source.
      </Body>
    </Card>
  );
}
