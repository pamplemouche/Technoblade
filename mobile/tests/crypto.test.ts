/**
 * Signatures ES384 des jetons Bedrock.
 *
 * Les serveurs signent en JWS : r et s bruts, sans normaliser S. Une signature
 * « haute » (s > n/2) est parfaitement valide, mais noble la rejette par défaut
 * — d'où ce test, qui en fabrique une exprès.
 */

import { createCipheriv, createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { p384 } from '@noble/curves/nist.js';
import {
  Bytes,
  createCipher,
  decodeJwt,
  deriveSessionKeys,
  generateKeyPair,
  sharedSecret,
  signJwt,
  verifyJwtSignature,
} from '../src/bedrock/crypto';

const ORDER = p384.Point.Fn.ORDER as bigint;

function scalar(bytes: Bytes): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function toBytes(value: bigint, length: number): Bytes {
  const bytes = new Uint8Array(length);
  let rest = value;
  for (let index = length - 1; index >= 0; index -= 1) {
    bytes[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return bytes;
}

/** Même signature, S remplacé par n - S : malléabilité ECDSA classique. */
function withHighS(signature: Bytes): Bytes {
  const high = Uint8Array.from(signature);
  high.set(toBytes(ORDER - scalar(signature.subarray(48)), 48), 48);
  return high;
}

describe('signature des jetons', () => {
  it('accepte une signature ES384 « haute » (JWS ne normalise pas S)', () => {
    const keys = generateKeyPair();
    const token = signJwt({ chain: [] }, keys.privateKey, keys.publicKeyDer);
    const [header, payload] = token.split('.');
    const publicKey = p384.getPublicKey(keys.privateKey, false);
    const signed = new TextEncoder().encode(`${header}.${payload}`);

    const high = withHighS(decodeJwt(token).signature);
    expect(scalar(high.subarray(48))).toBeGreaterThan(ORDER / 2n);

    // Sans l'option, noble refuse : c'est le piège qui a fait échouer la CI.
    expect(p384.verify(high, signed, publicKey)).toBe(false);
    expect(p384.verify(high, signed, publicKey, { lowS: false })).toBe(true);

    expect(() => verifyJwtSignature(`${header}.${payload}.${Buffer.from(high).toString('base64url')}`)).not.toThrow();
  });

  it('refuse une signature modifiée', () => {
    const keys = generateKeyPair();
    const token = signJwt({ chain: [] }, keys.privateKey, keys.publicKeyDer);
    const [header, payload, signature] = token.split('.');
    const tampered = Buffer.from(signature, 'base64url');
    tampered[0] ^= 0xff;
    expect(() => verifyJwtSignature(`${header}.${payload}.${tampered.toString('base64url')}`)).toThrow(
      'signature du jeton invalide',
    );
  });
});

describe('clé de session Bedrock', () => {
  it('calcule le même secret ECDH que Node', () => {
    const client = generateKeyPair();
    const server = generateKeyPair();
    const ecdh = createECDH('secp384r1');
    ecdh.setPrivateKey(Buffer.from(client.privateKey));
    const expected = ecdh.computeSecret(Buffer.from(server.publicKey));

    expect(Array.from(sharedSecret(client.privateKey, server.publicKey))).toEqual(Array.from(expected));
  });

  it('construit l’IV GCM complet : 12 octets de clé puis 00 00 00 02', () => {
    const client = generateKeyPair();
    const server = generateKeyPair();
    const salt = new TextEncoder().encode('🧂');
    const { secretKey, iv } = deriveSessionKeys(client.privateKey, server.publicKey, salt);

    expect(iv).toHaveLength(16);
    expect(Array.from(iv.subarray(0, 12))).toEqual(Array.from(secretKey.subarray(0, 12)));
    expect(Array.from(iv.subarray(12))).toEqual([0, 0, 0, 2]);
  });

  it('chiffre en AES-256-CTR avec un compteur continu, comme Node', () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => (index * 7) & 0xff);
    const iv = Uint8Array.from([...key.subarray(0, 12), 0, 0, 0, 2]);
    const data = Uint8Array.from({ length: 53 }, (_, index) => (index * 11) & 0xff);

    const ours = createCipher(key, iv).encrypt(data);
    const node = createCipheriv('aes-256-ctr', Buffer.from(key), Buffer.from(iv));
    const expected = Buffer.concat([node.update(Buffer.from(data)), node.final()]);

    expect(Array.from(ours)).toEqual(Array.from(expected));
  });
});
