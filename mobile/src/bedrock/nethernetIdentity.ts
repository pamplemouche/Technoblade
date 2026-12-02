/**
 * Identité SDP de NetherNet (`a=identity`).
 *
 * Le client signe les empreintes DTLS de son offre avec sa clé P-384 et
 * présente un `GameServerToken` signé par les services Minecraft. Le serveur
 * renvoie sa propre assertion ; on vérifie sa signature avant de donner la
 * réponse à WebRTC. Ces fonctions sont pures : elles se testent sans réseau.
 */

import { p384 } from '@noble/curves/nist.js';
import {
  KeyPair,
  SPKI_P384_PREFIX,
  base64Decode,
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  sha256Bytes,
} from './crypto';

export interface NetherNetIdentity {
  /** Jeton multiplayer signé par les services Minecraft. */
  token: string;
  privateKey: Uint8Array;
  /** Domaine de l'émetteur, affiché par les serveurs en HTTP simple. */
  domain?: string;
}

export interface Fingerprint {
  algorithm: string;
  digest: string;
}

const utf8 = new TextEncoder();

export function extractFingerprints(sdp: string): Fingerprint[] {
  const fingerprints: Fingerprint[] = [];
  for (const line of sdp.split(/\r?\n/)) {
    const match = line.match(/^a=fingerprint:(\S+)\s+(\S+)/);
    if (match) fingerprints.push({ algorithm: match[1], digest: match[2] });
  }
  return fingerprints;
}

/** JSON canonique attendu par les serveurs (ordre algorithm puis digest). */
export function fingerprintsPayload(fingerprints: Fingerprint[]): string {
  return JSON.stringify({ fingerprint: fingerprints });
}

/** JWS détaché ES384 : `<header>..<signature>`, payload reconstruit par le pair. */
function detachedEs384(payload: string, privateKey: Uint8Array): string {
  const header = base64UrlEncode(utf8.encode(JSON.stringify({ alg: 'ES384' })));
  const body = base64UrlEncode(utf8.encode(payload));
  const signature = p384.sign(utf8.encode(`${header}.${body}`), privateKey);
  return `${header}..${base64UrlEncode(signature)}`;
}

export function buildIdentityAttribute(sdp: string, identity: NetherNetIdentity): string {
  const fingerprints = extractFingerprints(sdp);
  if (fingerprints.length === 0) throw new Error('offre NetherNet sans empreinte DTLS');
  const assertion = JSON.stringify({
    fingerprints: detachedEs384(fingerprintsPayload(fingerprints), identity.privateKey),
    token: identity.token,
  });
  const envelope = JSON.stringify({
    assertion,
    idp: { domain: identity.domain ?? '', protocol: 'default' },
  });
  return base64Encode(utf8.encode(envelope));
}

/** Ajoute (ou remplace) `a=identity` avant la première ligne `m=`. */
export function attachIdentity(sdp: string, identity: NetherNetIdentity): string {
  const value = buildIdentityAttribute(sdp, identity);
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/).filter((line) => !line.startsWith('a=identity:'));
  const media = lines.findIndex((line) => line.startsWith('m='));
  const identityLine = `a=identity:${value}`;
  if (media < 0) lines.push(identityLine);
  else lines.splice(media, 0, identityLine);
  return lines.join(eol);
}

export interface VerifiedAnswer {
  sdp: string;
  fingerprint: string;
}

/** Vérifie l'assertion du serveur et retire `a=identity` avant WebRTC. */
export function verifyServerIdentity(answer: string): VerifiedAnswer {
  const identities = answer.split(/\r?\n/).filter((line) => line.startsWith('a=identity:'));
  if (identities.length !== 1) throw new Error('réponse NetherNet sans identité unique');

  let envelope: { assertion?: unknown; idp?: { protocol?: unknown } };
  try {
    envelope = JSON.parse(new TextDecoder().decode(base64Decode(identities[0].slice('a=identity:'.length))));
  } catch {
    throw new Error('identité NetherNet illisible');
  }
  if (envelope.idp?.protocol !== 'default') throw new Error('protocole d’identité NetherNet inconnu');

  let assertion: { fingerprints?: unknown; token?: unknown };
  try {
    assertion = JSON.parse(String(envelope.assertion));
  } catch {
    throw new Error('assertion NetherNet illisible');
  }
  if (typeof assertion.token !== 'string' || typeof assertion.fingerprints !== 'string') {
    throw new Error('assertion NetherNet incomplète');
  }

  const token = decodeJwt(assertion.token);
  if (typeof token.payload.exp === 'number' && token.payload.exp * 1000 < Date.now()) {
    throw new Error('jeton NetherNet du serveur expiré');
  }
  const publicKey = publicKeyFromCpk(token.payload.cpk);
  if (!p384.verify(token.signature, utf8.encode(token.signedPart), publicKey, { lowS: false })) {
    throw new Error('signature du jeton NetherNet invalide');
  }

  const parts = assertion.fingerprints.split('.');
  if (parts.length !== 3 || parts[1] !== '') throw new Error('JWS d’empreintes NetherNet invalide');
  const fingerprints = extractFingerprints(answer);
  if (fingerprints.length === 0) throw new Error('réponse NetherNet sans empreinte DTLS');
  const signingInput = `${parts[0]}.${base64UrlEncode(utf8.encode(fingerprintsPayload(fingerprints)))}`;
  if (!p384.verify(base64UrlDecode(parts[2]), utf8.encode(signingInput), publicKey, { lowS: false })) {
    throw new Error('empreintes NetherNet non signées par le serveur');
  }

  const lines = answer.split(/\r?\n/).filter((line) => !line.startsWith('a=identity:'));
  return {
    sdp: lines.join('\r\n'),
    fingerprint: `sha256:${hex(sha256Bytes(spkiDer(publicKey)))}`,
  };
}

function decodeJwt(token: string): {
  payload: Record<string, any>;
  signature: Uint8Array;
  signedPart: string;
} {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('jeton NetherNet mal formé');
  try {
    return {
      payload: JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))),
      signature: base64UrlDecode(parts[2]),
      signedPart: `${parts[0]}.${parts[1]}`,
    };
  } catch {
    throw new Error('jeton NetherNet illisible');
  }
}

function publicKeyFromCpk(cpk: unknown): Uint8Array {
  if (typeof cpk === 'string' && cpk.length > 0) {
    const der = base64Decode(cpk);
    const raw = der.subarray(der.length - 97);
    if (raw.length !== 97 || raw[0] !== 0x04) throw new Error('clé cpk NetherNet invalide');
    return Uint8Array.from(raw);
  }
  if (cpk && typeof cpk === 'object') {
    const jwk = cpk as { kty?: string; crv?: string; x?: string; y?: string };
    if (jwk.kty === 'EC' && jwk.crv === 'P-384' && jwk.x && jwk.y) {
      const x = base64UrlDecode(jwk.x);
      const y = base64UrlDecode(jwk.y);
      if (x.length !== 48 || y.length !== 48) throw new Error('coordonnées cpk NetherNet invalides');
      return Uint8Array.from([0x04, ...x, ...y]);
    }
  }
  throw new Error('clé cpk NetherNet absente');
}

function spkiDer(raw: Uint8Array): Uint8Array {
  const der = new Uint8Array(SPKI_P384_PREFIX.length + raw.length);
  der.set(SPKI_P384_PREFIX, 0);
  der.set(raw, SPKI_P384_PREFIX.length);
  return der;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Clé publique d'une paire, au format brut P-384 (utile aux tests). */
export function publicKeyOf(keys: KeyPair): Uint8Array {
  return keys.publicKey;
}
