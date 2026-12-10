/**
 * Cryptographie du login Bedrock.
 *
 * Bedrock n'utilise ni RSA ni X25519 : c'est de l'ECDSA **P-384** (ES384) pour
 * signer les jetons et de l'ECDH sur la même courbe pour l'échange de clés. Le
 * chiffrement de session est de l'AES-256 en mode GCM utilisé **en flux** : le
 * serveur n'envoie jamais l'étiquette d'authentification, l'intégrité repose sur
 * un condensé SHA-256 tronqué ajouté à chaque message.
 */

import { p384 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { aesCtrStream } from './ctr';

export type Bytes = Uint8Array;

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64Encode(bytes: Bytes): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += BASE64[a >> 2];
    out += BASE64[((a & 0x03) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : BASE64[((b & 0x0f) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : BASE64[c & 0x3f];
  }
  return out;
}

export function base64Decode(text: string): Bytes {
  const clean = text.replace(/=+$/, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = BASE64.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

export function base64UrlEncode(bytes: Bytes): string {
  return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text: string): Bytes {
  return base64Decode(text.replace(/-/g, '+').replace(/_/g, '/'));
}

const utf8 = new TextEncoder();

/** Préfixe DER/SPKI d'une clé publique P-384 non compressée (97 octets). */
export const SPKI_P384_PREFIX = Uint8Array.from([
  0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05, 0x2b, 0x81, 0x04,
  0x00, 0x22, 0x03, 0x62, 0x00,
]);

export interface KeyPair {
  /** Clé privée brute (48 octets). */
  privateKey: Bytes;
  /** Point public non compressé (97 octets, préfixe 0x04). */
  publicKey: Bytes;
  /** Clé publique au format DER/SPKI, base64 : c'est le `x5u` des jetons. */
  publicKeyDer: string;
}

export function generateKeyPair(): KeyPair {
  const privateKey = p384.utils.randomSecretKey();
  const publicKey = p384.getPublicKey(privateKey, false);
  const der = new Uint8Array(SPKI_P384_PREFIX.length + publicKey.length);
  der.set(SPKI_P384_PREFIX, 0);
  der.set(publicKey, SPKI_P384_PREFIX.length);
  return { privateKey, publicKey, publicKeyDer: base64Encode(der) };
}

/** Point public à partir d'une clé DER/SPKI base64 (celle du serveur). */
export function publicKeyFromDer(der: string): Bytes {
  const bytes = base64Decode(der);
  const raw = bytes.subarray(SPKI_P384_PREFIX.length);
  if (raw.length !== 97 || raw[0] !== 0x04) throw new Error('clé publique P-384 inattendue');
  return raw;
}

export interface JwtHeader {
  alg?: string;
  x5u?: string;
  typ?: string;
}

export interface JwtOptions {
  /** `self` pour les jetons auto-signés, sinon omis. */
  issuer?: string;
  audience?: string;
  expiresInSeconds?: number;
  noTimestamp?: boolean;
  header?: JwtHeader;
}

export function signJwt(payload: Record<string, unknown>, privateKey: Bytes, keyPairDer: string, options: JwtOptions = {}): string {
  const header = { alg: 'ES384', ...options.header, x5u: options.header?.x5u ?? keyPairDer };
  const claims: Record<string, unknown> = { ...payload };
  if (!options.noTimestamp) {
    const now = Math.floor(Date.now() / 1000);
    claims.nbf = now - 60;
    claims.exp = now + (options.expiresInSeconds ?? 3600);
  }
  if (options.issuer) claims.iss = options.issuer;
  if (options.audience) claims.aud = options.audience;

  const unsigned = `${base64UrlEncode(utf8.encode(JSON.stringify(header)))}.${base64UrlEncode(utf8.encode(JSON.stringify(claims)))}`;
  const signature = p384.sign(utf8.encode(unsigned), privateKey);
  return `${unsigned}.${base64UrlEncode(signature)}`;
}

export interface DecodedJwt {
  header: JwtHeader & Record<string, unknown>;
  payload: Record<string, any>;
  signature: Bytes;
  signedPart: string;
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('jeton JWT mal formé');
  return {
    header: JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]))),
    payload: JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))),
    signature: base64UrlDecode(parts[2]),
    signedPart: `${parts[0]}.${parts[1]}`,
  };
}

/** Vérifie la signature avec la clé annoncée dans l'en-tête `x5u`. */
export function verifyJwtSignature(token: string): DecodedJwt {
  const decoded = decodeJwt(token);
  if (!decoded.header.x5u) throw new Error('jeton sans clé publique (x5u)');
  const publicKey = publicKeyFromDer(String(decoded.header.x5u));
  // `lowS` est vrai par défaut chez noble : or JWS signe sans normaliser S, et
  // une signature « haute » (une chance sur deux) serait rejetée à tort.
  const ok = p384.verify(decoded.signature, utf8.encode(decoded.signedPart), publicKey, { lowS: false });
  if (!ok) throw new Error('signature du jeton invalide');
  return decoded;
}

/** Secret partagé ECDH : la coordonnée X du point commun (48 octets). */
export function sharedSecret(privateKey: Bytes, peerPublicKey: Bytes): Bytes {
  const point = p384.getSharedSecret(privateKey, peerPublicKey, false);
  return Uint8Array.from(point.subarray(1, 49));
}

export interface SessionKeys {
  sharedSecret: Bytes;
  secretKey: Bytes;
  iv: Bytes;
}

/**
 * `secretKey = sha256(salt || secret partagé)`.
 *
 * Le compteur GCM démarre à 2 : l'IV complet est donc
 * `secretKey[0..12] || 00 00 00 02`, et non les seuls 12 premiers octets.
 */
export function deriveSessionKeys(privateKey: Bytes, peerPublicKey: Bytes, salt: Bytes): SessionKeys {
  const secret = sharedSecret(privateKey, peerPublicKey);
  const secretKey = sha256(new Uint8Array([...salt, ...secret]));
  const iv = new Uint8Array(16);
  iv.set(secretKey.subarray(0, 12), 0);
  iv.set([0, 0, 0, 2], 12);
  return { sharedSecret: secret, secretKey, iv };
}

/**
 * Condensé d'intégrité ajouté à chaque message chiffré :
 * `sha256(compteur LE 64 bits || clair || clé de session)[0..8]`.
 */
export function packetChecksum(plaintext: Bytes, counter: bigint, secretKey: Bytes): Bytes {
  const counterBytes = new Uint8Array(8);
  let value = counter;
  for (let index = 0; index < 8; index += 1) {
    counterBytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  return sha256(new Uint8Array([...counterBytes, ...plaintext, ...secretKey])).subarray(0, 8);
}

export interface Cipher {
  encrypt(data: Bytes): Bytes;
  decrypt(data: Bytes): Bytes;
}

/** Chiffreur de session : AES-256 en flux continu (voir `ctr.ts`). */
export function createCipher(secretKey: Bytes, iv: Bytes): Cipher {
  const encryptStream = aesCtrStream(secretKey, iv);
  const decryptStream = aesCtrStream(secretKey, iv);
  return {
    encrypt: (data) => encryptStream(data),
    decrypt: (data) => decryptStream(data),
  };
}

export function sha256Bytes(data: Bytes): Bytes {
  return sha256(data);
}
