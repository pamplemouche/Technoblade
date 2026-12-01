/**
 * Encodage des paquets Bedrock avec les schémas de `minecraft-data`.
 *
 * Ce test garde les types maison que protodef ne fournit pas (`uuid`, `nbt`,
 * `lnbt`, `encapsulated`, `optionalOnRemaining`) : leur absence ne se voit qu'à
 * l'encodage d'un paquet précis — le `login`, par exemple, échoue avec
 * « missing data type: encapsulated ».
 */

import { describe, expect, it } from 'vitest';
import { BedrockCodec, BUNDLED_VERSIONS, schemaForProtocol } from '../src/bedrock/codec';
import { authInputParams } from '../src/bedrock/inputs';
import { generateKeyPair } from '../src/bedrock/crypto';
import { buildLoginPacket } from '../src/bedrock/login';

const codec = new BedrockCodec(schemaForProtocol(786));

describe('codec Bedrock', () => {
  it('expose la version du schéma choisi', () => {
    expect(codec.protocolVersion).toBe(786);
    expect(codec.version).toBe('1.21.70');
  });

  it('encode un login complet (chaîne JWT + champs encapsulés)', () => {
    const login = buildLoginPacket({
      profile: { name: 'LeBlade', uuid: '0123456789abcdef0123456789abcdef' },
      keys: generateKeyPair(),
      protocolVersion: 786,
      version: '1.21.70',
      serverAddress: '127.0.0.1:19132',
    });

    const packet = codec.encode('login', login);
    expect(packet[0]).toBe(0x01);
    expect(packet.length).toBeGreaterThan(1_000);

    const decoded = codec.decode(packet);
    expect(decoded.name).toBe('login');
    expect(JSON.parse(decoded.params.tokens.identity).chain).toHaveLength(1);
  });

  it('encode et relit une discussion', () => {
    const packet = codec.encode('text', {
      type: 'chat',
      needs_translation: false,
      source_name: '',
      message: 'gg',
      xuid: '',
      platform_chat_id: '',
      filtered_message: '',
    });
    expect(codec.decode(packet)).toMatchObject({ name: 'text', params: { message: 'gg' } });
  });

  /**
   * Deux pièges de l'interpréteur de protodef, réparés dans `repairSchema` :
   * un `switch` sans `default` et un `compareTo` pointé (`input_data.block_action`).
   * Sans la réparation, le champ `block_action` disparaît silencieusement du
   * paquet et le serveur ne voit jamais le bloc cassé.
   */
  it.each(BUNDLED_VERSIONS.map((entry) => [entry.version, entry.protocolVersion]))(
    'conserve les actions de bloc dans les entrées joueur (%s)',
    (_version, protocolVersion) => {
      const bundled = new BedrockCodec(schemaForProtocol(protocolVersion));
      const packet = bundled.encode(
        'player_auth_input',
        authInputParams({
          modern: bundled.modernInput,
          position: { x: 1, y: 64, z: 2 },
          yaw: 0,
          pitch: 0,
          move: { x: 0, z: 0 },
          delta: { x: 0, y: 0, z: 0 },
          tick: 5n,
          flags: ['sprinting'],
          blocks: [{ action: 'start_break', position: { x: 1, y: 63, z: 2 }, face: 1 }],
        })
      );

      expect(bundled.decode(packet).params.block_action).toEqual([
        { action: 'start_break', position: { x: 1, y: 63, z: 2 }, face: 1 },
      ]);
    }
  );

  it('encode un geste de bras sans champ optionnel', () => {
    const packet = codec.encode('animate', { action_id: 'swing_arm', runtime_entity_id: 1n });
    expect(codec.decode(packet)).toMatchObject({ name: 'animate', params: { action_id: 'swing_arm' } });
  });
});
