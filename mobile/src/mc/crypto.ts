/**
 * Crypto du login Java `online-mode=true` (protocoles 765 à 777).
 *
 * - secret partagé de 16 octets, chiffré en RSA PKCS#1 v1.5 avec la clé
 *   publique du serveur (DER X.509 reçu dans Encryption Request) ;
 * - empreinte de session SHA-1 au format hexadécimal signé de Java
 *   (`BigInteger.toString(16)`), celle qu'attend `sessionserver` ;
 * - flux AES-128 CFB8 continu, clé = IV = secret partagé, dans les deux
 *   sens. CFB8 avance d'un octet à la fois : le registre est décalé du
 *   dernier octet chiffré, pas d'un bloc entier (ce serait CFB128).
 *
 * Aucune dépendance ajoutée : `@noble/ciphers` fournit le bloc AES (ECB sans
 * padding) et `@noble/hashes` le SHA-1, déjà embarqués pour Bedrock.
 */

import { unsafe } from "@noble/ciphers/aes.js";
import { sha1 } from "@noble/hashes/legacy.js";

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const cryptoObject = (globalThis as { crypto?: Crypto }).crypto;
  if (!cryptoObject?.getRandomValues) {
    throw new Error("générateur aléatoire indisponible : impossible de négocier le chiffrement du login");
  }
  cryptoObject.getRandomValues(bytes);
  return bytes;
}

/**
 * Flux AES-128 CFB8. Chaque appel continue le flux précédent : les frontières
 * des morceaux TCP ne doivent jamais réinitialiser le registre.
 */
export function aesCfb8Stream(key: Uint8Array, iv: Uint8Array): (data: Uint8Array) => Uint8Array {
  if (key.length !== 16 || iv.length !== 16) {
    throw new Error(`clé/IV AES-128 attendus (16 octets), reçu ${key.length}/${iv.length}`);
  }
  const register = Uint8Array.from(iv);
  // Bloc AES bas niveau : l'API ECB refuse de chiffrer deux fois avec la même
  // clé, or CFB8 chiffre le registre à chaque octet.
  const expanded = unsafe.expandKeyLE(key);
  return (data: Uint8Array): Uint8Array => {
    const output = new Uint8Array(data.length);
    for (let index = 0; index < data.length; index += 1) {
      const keystream = unsafe.encryptBlock(expanded, Uint8Array.from(register))[0];
      const cipherByte = data[index] ^ keystream;
      output[index] = cipherByte;
      register.copyWithin(0, 1);
      register[15] = cipherByte;
    }
    return output;
  };
}

/**
 * Déchiffrement CFB8 : le registre avance avec l'octet **chiffré reçu**, pas
 * avec l'octet clair retrouvé. C'est la seule différence avec le chiffrement.
 */
export function aesCfb8DecryptStream(key: Uint8Array, iv: Uint8Array): (data: Uint8Array) => Uint8Array {
  if (key.length !== 16 || iv.length !== 16) {
    throw new Error(`clé/IV AES-128 attendus (16 octets), reçu ${key.length}/${iv.length}`);
  }
  const register = Uint8Array.from(iv);
  const expanded = unsafe.expandKeyLE(key);
  return (data: Uint8Array): Uint8Array => {
    const output = new Uint8Array(data.length);
    for (let index = 0; index < data.length; index += 1) {
      const keystream = unsafe.encryptBlock(expanded, Uint8Array.from(register))[0];
      output[index] = data[index] ^ keystream;
      register.copyWithin(0, 1);
      register[15] = data[index];
    }
    return output;
  };
}

/** Empreinte envoyée à `sessionserver.mojang.com/session/minecraft/join`. */
export function serverHash(serverId: string, sharedSecret: Uint8Array, publicKeyDer: Uint8Array): string {
  const prefix = new TextEncoder().encode(serverId);
  const material = new Uint8Array(prefix.length + sharedSecret.length + publicKeyDer.length);
  material.set(prefix, 0);
  material.set(sharedSecret, prefix.length);
  material.set(publicKeyDer, prefix.length + sharedSecret.length);
  return signedHex(sha1(material));
}

/** Hexadécimal signé façon Java : signe, pas de zéros de tête, minuscules. */
export function signedHex(digest: Uint8Array): string {
  let value = 0n;
  for (const byte of digest) value = (value << 8n) | BigInt(byte);
  const signed = BigInt.asIntN(digest.length * 8, value);
  return signed.toString(16);
}

interface RsaPublicKey {
  modulus: bigint;
  exponent: bigint;
  /** Taille du module en octets : longueur du bloc chiffré. */
  size: number;
}

/** Lit un SubjectPublicKeyInfo DER et en extrait module et exposant RSA. */
export function parseRsaPublicKey(der: Uint8Array): RsaPublicKey {
  const outer = readTlv(der, 0);
  if (outer.tag !== 0x30) throw new Error("clé publique du serveur illisible (séquence X.509 attendue)");
  const algorithm = readTlv(der, outer.contentStart);
  if (algorithm.tag !== 0x30) throw new Error("clé publique du serveur illisible (algorithme absent)");
  const bitString = readTlv(der, algorithm.end);
  if (bitString.tag !== 0x03 || der[bitString.contentStart] !== 0) {
    throw new Error("clé publique du serveur illisible (bit string attendu)");
  }
  const sequence = readTlv(der, bitString.contentStart + 1);
  if (sequence.tag !== 0x30) throw new Error("clé publique RSA illisible (séquence attendue)");
  const modulusTlv = readTlv(der, sequence.contentStart);
  const exponentTlv = readTlv(der, modulusTlv.end);
  if (modulusTlv.tag !== 0x02 || exponentTlv.tag !== 0x02) {
    throw new Error("clé publique RSA illisible (entiers attendus)");
  }
  const modulusBytes = stripLeadingZero(der.subarray(modulusTlv.contentStart, modulusTlv.end));
  return {
    modulus: bytesToBigInt(modulusBytes),
    exponent: bytesToBigInt(der.subarray(exponentTlv.contentStart, exponentTlv.end)),
    size: modulusBytes.length
  };
}

/** Chiffrement RSA PKCS#1 v1.5 avec la clé publique du serveur. */
export function rsaEncrypt(publicKeyDer: Uint8Array, message: Uint8Array): Uint8Array {
  const { modulus, exponent, size } = parseRsaPublicKey(publicKeyDer);
  if (message.length > size - 11) {
    throw new Error(`message trop long pour la clé RSA du serveur (${message.length} > ${size - 11})`);
  }
  const paddingLength = size - message.length - 3;
  const padding = new Uint8Array(paddingLength);
  // PS : octets aléatoires non nuls, au moins 8.
  let filled = 0;
  while (filled < paddingLength) {
    for (const byte of randomBytes(paddingLength - filled)) {
      if (byte !== 0 && filled < paddingLength) padding[filled++] = byte;
    }
  }
  const encoded = new Uint8Array(size);
  encoded[1] = 0x02;
  encoded.set(padding, 2);
  encoded[2 + paddingLength] = 0x00;
  encoded.set(message, 3 + paddingLength);
  const cipher = modPow(bytesToBigInt(encoded), exponent, modulus);
  return bigIntToBytes(cipher, size);
}

function readTlv(bytes: Uint8Array, offset: number): { tag: number; contentStart: number; end: number } {
  if (offset + 2 > bytes.length) throw new Error("clé publique du serveur tronquée");
  const tag = bytes[offset];
  let cursor = offset + 1;
  let length = bytes[cursor++];
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || cursor + count > bytes.length) {
      throw new Error("clé publique du serveur illisible (longueur DER)");
    }
    length = 0;
    for (let index = 0; index < count; index += 1) length = (length << 8) | bytes[cursor++];
  }
  if (cursor + length > bytes.length) throw new Error("clé publique du serveur tronquée");
  return { tag, contentStart: cursor, end: cursor + length };
}

function stripLeadingZero(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  return bytes.subarray(start);
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bigIntToBytes(value: bigint, size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let remaining = value;
  for (let index = size - 1; index >= 0; index -= 1) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let factor = base % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
    power >>= 1n;
  }
  return result;
}
