/**
 * Encodage des paquets Bedrock avec les schémas de `minecraft-data`.
 *
 * Ce test garde les types maison que protodef ne fournit pas (`uuid`, `nbt`,
 * `lnbt`, `encapsulated`, `optionalOnRemaining`) : leur absence ne se voit qu'à
 * l'encodage d'un paquet précis — le `login`, par exemple, échoue avec
 * « missing data type: encapsulated ».
 */

import { describe, expect, it } from 'vitest';
import {
  BedrockCodec,
  BUNDLED_VERSIONS,
  LATEST_GAME_VERSION,
  LATEST_PROTOCOL_VERSION,
  schemaForProtocol,
} from '../src/bedrock/codec';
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

  it('encode resource_pack_client_response au format filaire réel', () => {
    // Statut VarUInt décalé d'un cran, pas de compteur hors Downloading :
    // le schéma protodef ne sait pas relire ce paquet, on vérifie les octets.
    expect(
      Array.from(codec.encode('resource_pack_client_response', {
        response_status: 'completed',
        resourcepackids: [],
      })),
    ).toEqual([0x08, 3, 28, ...new TextEncoder().encode('resource_pack_stack_finished')]);
  });

  it('encode RequestNetworkSettings 0xC1 avec le protocole 2259 (0x000008d3)', () => {
    const modern = new BedrockCodec(schemaForProtocol(2259));
    const packet = modern.encode('request_network_settings', { client_protocol: 2259 });

    expect(Array.from(packet)).toEqual([0xc1, 0x01, 0x00, 0x00, 0x08, 0xd3]);
    expect(modern.decode(packet)).toMatchObject({
      name: 'request_network_settings',
      params: { client_protocol: 2259 },
    });
  });

  it('annonce 2259 / 1.26.70 comme version NetherNet par défaut', () => {
    expect(LATEST_PROTOCOL_VERSION).toBe(2259);
    expect(LATEST_GAME_VERSION).toBe('1.26.70');
    expect(schemaForProtocol(2259).protocolVersion).toBe(2259);
  });

  it('encode resource_pack_client_response au format filaire réel', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));
    // Statut VarUInt décalé d'un cran, sans compteur hors Downloading : c'est ce
    // que le Realm lit, l'ancien encodage déclenchait une violation.
    expect(
      Array.from(modern.encode('resource_pack_client_response', {
        response_status: 'have_all_packs',
        resourcepackids: [],
      })),
    ).toEqual([0x08, 2, 20, ...new TextEncoder().encode('downloading_finished')]);
    expect(
      Array.from(modern.encode('resource_pack_client_response', {
        response_status: 'completed',
        resourcepackids: [],
      })),
    ).toEqual([0x08, 3, 28, ...new TextEncoder().encode('resource_pack_stack_finished')]);
  });

  it('encode serverbound_loading_screen 1 et 2 au format filaire', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));
    // ID 312 en varint (b8 02), type en zigzag32, loading_screen_id absent.
    expect(
      Array.from(modern.encode('serverbound_loading_screen', { type: 1, loading_screen_id: undefined })),
    ).toEqual([0xb8, 0x02, 0x02, 0x00]);
    expect(
      Array.from(modern.encode('serverbound_loading_screen', { type: 2, loading_screen_id: undefined })),
    ).toEqual([0xb8, 0x02, 0x04, 0x00]);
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

  it('lit un network_settings moderne de 6 octets sans champs de throttle', () => {
    const packet = Uint8Array.from([0x8f, 0x01, 0x00, 0x01, 0x00, 0x00]);
    expect(codec.decode(packet)).toMatchObject({
      name: 'network_settings',
      params: {
        compression_threshold: 256,
        compression_algorithm: 'deflate',
        client_throttle: false,
        client_throttle_threshold: 0,
        client_throttle_scalar: 0,
      },
    });
  });

  it('lit network_settings avec compression none (0xFF)', () => {
    const packet = Uint8Array.from([
      0x8f, 0x01, // network_settings
      0x00, 0x02, // compression_threshold = 512 (lu16)
      0xff, 0x00, // compression_algorithm = none (lu16)
      0x00, // client_throttle
      0x00, // client_throttle_threshold
      0x00, 0x00, 0x00, 0x00, // client_throttle_scalar (lf32)
    ]);
    expect(codec.decode(packet)).toMatchObject({
      name: 'network_settings',
      params: { compression_threshold: 512, compression_algorithm: 'none' },
    });
  });

  it('ajoute packetId, offsets et début hexadécimal aux erreurs de décodage', () => {
    expect(() => codec.decode(Uint8Array.from([0x8f, 0x01, 0x00]))).toThrow(
      /packetId=143, byteOffset=0, byteLength=3, début=8f 01 00/,
    );
  });

  it('encode un geste de bras sans champ optionnel', () => {
    const packet = codec.encode('animate', { action_id: 'swing_arm', runtime_entity_id: 1n });
    expect(codec.decode(packet)).toMatchObject({ name: 'animate', params: { action_id: 'swing_arm' } });
  });

  it('encode le paquet text 1.26.70 avec category et has_filtered_message', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));
    expect(modern.textHasCategory).toBe(true);
    expect(modern.textHasFilteredMessageFlag).toBe(true);

    const packet = modern.encode('text', {
      needs_translation: false,
      category: 'authored',
      type: 'chat',
      source_name: 'Gamertag',
      message: 'gg',
      xuid: '1234',
      platform_chat_id: '',
      filtered_message: '',
      has_filtered_message: false,
    });

    expect(modern.decode(packet)).toMatchObject({
      name: 'text',
      params: {
        needs_translation: false,
        category: 'authored',
        type: 'chat',
        source_name: 'Gamertag',
        message: 'gg',
        xuid: '1234',
        has_filtered_message: false,
      },
    });
  });

  it('complète les champs text 1.26 absents avant la sérialisation', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));

    const packet = modern.encode('text', { message: 'gg' });

    expect(modern.decode(packet)).toMatchObject({
      name: 'text',
      params: {
        needs_translation: false,
        category: 'authored',
        type: 'chat',
        message: 'gg',
        xuid: '',
        has_filtered_message: false,
      },
    });
  });

  it('garde filtered_message nu dans le paquet text 1.21.70', () => {
    expect(codec.textHasCategory).toBe(false);
    expect(codec.textHasFilteredMessageFlag).toBe(false);
    const packet = codec.encode('text', {
      needs_translation: false,
      type: 'chat',
      source_name: 'Gamertag',
      message: 'gg',
      xuid: '',
      platform_chat_id: '',
      filtered_message: '',
    });
    expect(codec.decode(packet).params.filtered_message).toBe('');
  });

  it('lit inventory_content 1.26.70 avec un extra NBT moderne', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));
    const packet = Uint8Array.from([
      0x31, // inventory_content
      0x00, // window_id = inventory
      0x01, // un objet
      0x01, 0x00, // network_id = 1 (li16)
      0x01, 0x00, // count = 1
      0x00, // metadata
      0x00, // has_stack_id
      0x00, // block_runtime_id
      0x04, // longueur de extra
      0x0a, 0x00, 0x00, 0x00, // NBT compound vide, sans marqueur 0xFFFF
    ]);

    expect(modern.decode(packet)).toMatchObject({
      name: 'inventory_content',
      params: {
        input: [{ network_id: 1, count: 1, extra: { nbt: { type: 'compound' } } }],
      },
    });
  });

  it('lit inventory_content 1.26.70 même si un extra est opaque', () => {
    const modern = new BedrockCodec(schemaForProtocol(2225));
    const packet = Uint8Array.from([
      0x31, 0x00, 0x02,
      0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x02, 0xde, 0xad,
      0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);

    expect(modern.decode(packet).params.input).toEqual([
      { network_id: 1, count: 1, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { raw: Uint8Array.from([0xde, 0xad]) } },
      { network_id: 2, count: 3, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: {} },
    ]);
  });

  it('lit inventory_content ancien avec un objet vide', () => {
    const packet = Uint8Array.from([0x31, 0x00, 0x01, 0x00]);
    expect(codec.decode(packet).params.input).toEqual([{ network_id: 0 }]);
  });
});
