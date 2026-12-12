import { deflate, deflateRaw } from 'pako';
import { describe, expect, it } from 'vitest';
import { BATCH_HEADER, BedrockFraming, MAX_BATCH_BYTES, readVarInts } from '../src/bedrock/frame';
import { BedrockCodec, schemaForProtocol } from '../src/bedrock/codec';
import { packetChecksum } from '../src/bedrock/crypto';
import { snappyCompress } from '../src/bedrock/snappy';

function batch(...packets: Uint8Array[]): Uint8Array {
  const body: number[] = [];
  for (const packet of packets) {
    body.push(packet.length, ...packet);
  }
  return Uint8Array.from(body);
}

describe('trame Bedrock 0xFE', () => {
  it('lit les sous-paquets bruts avant network_settings', () => {
    const framing = new BedrockFraming();
    const packet = Uint8Array.from([0x8f, 0x01, 0x02, 0x03]);
    const wire = framing.encode(packet);

    expect(wire[0]).toBe(BATCH_HEADER);
    expect(wire[1]).toBe(packet.length);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('applique le seuil et l’algorithme après network_settings', () => {
    const framing = new BedrockFraming();
    framing.setCompression(0, 'deflate');
    const packet = Uint8Array.from([0x01, 0x02, 0x03, 0x04]);
    const wire = framing.encode(packet);

    expect(wire[1]).toBe(0x00);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('respecte le seuil avec l’en-tête non compressé', () => {
    const framing = new BedrockFraming();
    framing.setCompression(1_024, 'deflate');
    const packet = Uint8Array.from([0x01, 0x02, 0x03]);
    const wire = framing.encode(packet);

    expect(wire[1]).toBe(0xff);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('accepte l’algorithme none (0xFF)', () => {
    const framing = new BedrockFraming();
    framing.setCompression(0, 0xff);
    const packet = Uint8Array.from([0x01, 0x02, 0x03]);
    const wire = framing.encode(packet);

    expect(framing.compressionAlgorithm).toBe('none');
    expect(wire[1]).toBe(0xff);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('décompresse snappy', () => {
    const framing = new BedrockFraming();
    framing.setCompression(0, 'snappy');
    const packet = Uint8Array.from([0x01, 0x02, 0x03, 0x04]);
    const wire = framing.encode(packet);

    expect(wire[1]).toBe(0x01);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('emballe un text 1.26 dans le lot avec l’algorithme actif', () => {
    const codec = new BedrockCodec(schemaForProtocol(2225));
    const framing = new BedrockFraming();
    framing.setCompression(0, 'snappy');
    const packet = codec.encode('text', {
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

    const wire = framing.encode(packet);

    expect(wire[0]).toBe(BATCH_HEADER);
    expect(wire[1]).toBe(0x01);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('accepte l’octet snappy même si le protocole ne l’annonçait pas', () => {
    const framing = new BedrockFraming({ compressorInHeader: false });
    framing.setCompression(0, 'snappy');
    const packet = Uint8Array.from([0x01, 0x02, 0x03, 0x04]);
    const payload = Uint8Array.from([BATCH_HEADER, 0x01, ...snappyCompress(batch(packet))]);

    expect(framing.decode(payload)).toEqual([packet]);
  });

  it('accepte un flux zlib en plus du deflate brut', () => {
    const framing = new BedrockFraming();
    framing.setCompression(0, 'deflate');
    const packet = Uint8Array.from([0x8f, 0x01, 0x02]);
    const payload = Uint8Array.from([BATCH_HEADER, 0x00, ...deflate(batch(packet))]);

    expect(framing.decode(payload)).toEqual([packet]);
  });

  it('décompresse le header 0x00 même si le protocole ne l’annonçait pas', () => {
    const framing = new BedrockFraming({ compressorInHeader: false });
    framing.setCompression(0, 'deflate');
    const packet = Uint8Array.from([0x8f, 0x01, 0x02]);
    const payload = Uint8Array.from([BATCH_HEADER, 0x00, ...deflateRaw(batch(packet))]);

    expect(framing.decode(payload)).toEqual([packet]);
  });

  it('transporte un lot NetherNet sans en-tête 0xFE et sans compression avant 0x8F', () => {
    const framing = new BedrockFraming({ batchHeader: false });
    const packet = Uint8Array.from([0xc1, 0x01, 0x02]);
    const wire = framing.encode(packet);

    expect(wire[0]).toBe(packet.length);
    expect(Array.from(wire)).not.toContain(BATCH_HEADER);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('applique la compression NetworkSettings au lot NetherNet après 0x8F', () => {
    const framing = new BedrockFraming({ batchHeader: false });
    const packet = Uint8Array.from([0x09, 0x01, 0x02, 0x03]);
    framing.setCompression(0, 'snappy');
    const wire = framing.encode(packet);

    expect(wire[0]).toBe(0x01);
    expect(framing.decode(wire)).toEqual([packet]);
  });

  it('refuse un sous-paquet VarInt de plus de 8 Mo', () => {
    expect(() => readVarInts(Uint8Array.from([0x81, 0x80, 0x80, 0x04]))).toThrow(/8 Mo/);
  });

  it('refuse une décompression de plus de 8 Mo', () => {
    const framing = new BedrockFraming();
    framing.setCompression(0, 'deflate');
    const payload = Uint8Array.from([BATCH_HEADER, 0x00, ...deflateRaw(new Uint8Array(MAX_BATCH_BYTES + 1))]);

    expect(() => framing.decode(payload)).toThrow(/8 Mo/);
  });

  it('refuse un lot tronqué avec un offset explicite', () => {
    expect(() => readVarInts(Uint8Array.from([0x05, 0x01]))).toThrow(/lot Bedrock tronqué/);
    expect(() => readVarInts(Uint8Array.from([0x80]))).toThrow(/VarInt/);
  });

  it('ajoute le checksum avant le chiffrement et avant 0xFE', () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index);
    const iv = Uint8Array.from([...key.subarray(0, 12), 0, 0, 0, 2]);
    let captured: Uint8Array | null = null;
    const framing = new BedrockFraming();
    framing.enableEncryption(key, iv, {
      encrypt: (data) => {
        captured = Uint8Array.from(data);
        return data;
      },
      decrypt: (data) => data,
    });
    framing.setCompression(0, 'none');

    const wire = framing.encode(Uint8Array.from([0x04]));

    expect(wire[0]).toBe(BATCH_HEADER);
    expect(captured).not.toBeNull();
    const plaintext = captured!;
    // 0xFF (aucun compresseur) + VarInt 1 + paquet 0x04, puis 8 octets de checksum.
    expect(Array.from(plaintext.subarray(0, plaintext.length - 8))).toEqual([0xff, 0x01, 0x04]);
    expect(Array.from(plaintext.subarray(-8))).toEqual(
      Array.from(packetChecksum(plaintext.subarray(0, plaintext.length - 8), 0n, key)),
    );
  });
});

describe('lot NetherNet sans marqueur de compression', () => {
  it('encode et décode le login tel quel après network_settings', () => {
    const framing = new BedrockFraming({ compressorInHeader: false, batchHeader: false });
    framing.setCompression(256, 'none');
    const packet = new Uint8Array([0xc1, 0x01, 0x02, 0x03]);
    const wire = framing.encode(packet);
    // Aucun octet 0xFF/0x00 devant : le premier octet est la longueur du paquet.
    expect(wire[0]).toBe(packet.length);
    expect(framing.decode(wire)).toEqual([packet]);
  });
});
