/**
 * Chaîne d'identité du login Bedrock.
 *
 * Le client présente deux jetons ES384 auto-signés par sa propre clé P-384 :
 * un jeton d'identité (qui annonce la clé et le profil) et un jeton de données
 * (skin, appareil, version). Le serveur les recoupe avec la clé annoncée, puis
 * signe sa propre clé dans `server_to_client_handshake` pour l'échange ECDH.
 */

import skinData from '../../assets/bedrock/skin.json';
import {
  KeyPair,
  base64Decode,
  base64Encode,
  base64UrlDecode,
  decodeJwt,
  deriveSessionKeys,
  signJwt,
  verifyJwtSignature,
} from './crypto';
import { normalizeUuid, randomUuid } from './uuid';

export interface Profile {
  /** Pseudonyme affiché. */
  name: string;
  /** UUID du joueur, sans tirets si possible. */
  uuid: string;
  xuid?: string;
}

export interface LoginOptions {
  profile: Profile;
  keys: KeyPair;
  /** Version du protocole Bedrock négociée avec le serveur. */
  protocolVersion: number;
  /** Version lisible (1.21.70, 1.26.70…), pour le jeton de données. */
  version: string;
  serverAddress: string;
  deviceOS?: number;
  language?: string;
  /**
   * Chaîne signée par Mojang (`multiplayer.minecraft.net`). Absente en hors
   * ligne : le client signe alors lui-même son jeton d'identité.
   */
  chain?: string[];
  /** Jeton multiplayer des services Minecraft, requis par NetherNet (1.21.90+). */
  multiplayerToken?: string;
}

const TITLE_ID = '896928775';

/**
 * Le protocole suffit à fixer `GameVersion` : un Realm 1.26.70 annonce 2259,
 * même si l'interface a gardé une version lisible plus ancienne.
 */
const GAME_VERSION_BY_PROTOCOL: Record<number, string> = {
  2259: '1.26.70',
  2225: '1.26.60',
  786: '1.21.70',
};

export function gameVersionFor(protocolVersion: number, fallback = ''): string {
  return GAME_VERSION_BY_PROTOCOL[protocolVersion] ?? (fallback || '1.26.70');
}

function randomHex(bytes: number, upper = false): string {
  const data = new Uint8Array(bytes);
  for (let index = 0; index < bytes; index += 1) data[index] = Math.floor(Math.random() * 256);
  const text = Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return upper ? text.toUpperCase() : text;
}

/**
 * `DeviceId` n'a pas le même format selon `DeviceOS` et les Realms le
 * vérifient : Android/Win32 = hex minuscule, iOS = hex majuscule, Xbox =
 * base64 de 32 octets, Orbis = UUID.
 */
export function deviceIdFor(deviceOS?: number): string {
  switch (deviceOS) {
    case 1: // Android
    case 7: // Win32
    case 8: // Win10
      return randomHex(16);
    case 2: // iOS : identifierForVendor, UUID majuscule avec tirets
      return randomUuid().toUpperCase();
    case 11: // Orbis
      return randomUuid();
    case 13: // Xbox
      return base64Encode(Uint8Array.from({ length: 32 }, () => Math.floor(Math.random() * 256)));
    default:
      // Hors ligne/tests : l'ancien UUID reste accepté par les serveurs souples.
      return randomUuid();
  }
}

/** Le format du lot d'identité a changé en 1.21.90 (`newLoginIdentityFields`). */
export function usesNewIdentityFields(protocolVersion: number): boolean {
  return protocolVersion >= 800;
}

export function buildIdentityChain(options: LoginOptions): string {
  const { keys, profile } = options;
  return signJwt(
    {
      extraData: {
        displayName: profile.name || 'Technoblade',
        identity: normalizeUuid(profile.uuid),
        titleId: TITLE_ID,
        XUID: String(profile.xuid || '0'),
      },
      certificateAuthority: true,
      identityPublicKey: keys.publicKeyDer,
    },
    keys.privateKey,
    keys.publicKeyDer,
    { issuer: 'self', expiresInSeconds: 3600, header: { alg: 'ES384', x5u: keys.publicKeyDer } },
  );
}

function playFabIdFromToken(token: string | undefined): string {
  if (token) {
    try {
      const mid = decodeJwt(token).payload.mid;
      if (typeof mid === 'string' && mid.length > 0) return mid;
    } catch {
      // jeton illisible : repli ci-dessous
    }
  }
  return randomUuid().replace(/-/g, '').slice(0, 16).toLowerCase();
}

export function buildUserChain(options: LoginOptions): string {
  const { keys, profile } = options;
  const deviceOS = options.deviceOS ?? 7;
  const authenticated = Boolean(options.chain && options.chain.length > 0);
  const payload: Record<string, unknown> = {
    ...(skinData as Record<string, unknown>),
    ClientRandomId: Date.now() || 1,
    // Cohérence plateforme : tactile + Pocket sur mobile, souris + Classic sinon.
    CurrentInputMode: deviceOS === 1 || deviceOS === 2 ? 2 : 1,
    DefaultInputMode: deviceOS === 1 || deviceOS === 2 ? 2 : 1,
    DeviceId: deviceIdFor(options.deviceOS),
    DeviceModel: deviceOS === 2 ? 'iPhone14,5' : deviceOS === 1 ? 'SM-S918B' : 'System Product Name',
    DeviceOS: deviceOS,
    GameVersion: gameVersionFor(options.protocolVersion, options.version),
    GuiScale: -1,
    LanguageCode: options.language ?? 'fr_FR',
    GraphicsMode: 1,
    PlatformOfflineId: '',
    // En auth Xbox complète, le XUID voyage ici aussi ; vide serait incohérent.
    PlatformOnlineId: authenticated ? String(profile.xuid ?? '') : '',
    // Le vrai PlayFabId est le claim `mid` du jeton multiplayer : un ID
    // inventé contredit le jeton que le Realm vérifie en parallèle.
    PlayFabId: playFabIdFromToken(options.multiplayerToken),
    SelfSignedId: randomUuid(),
    ServerAddress: options.serverAddress,
    // Depuis 1.26.10 l'identité voyage dans le Token : le nom n'a plus
    // d'autre endroit où aller que ThirdPartyName (@jsprismarine/auth).
    ThirdPartyName: profile.name,
    ThirdPartyNameOnly: false,
    UIProfile: deviceOS === 1 || deviceOS === 2 ? 1 : 0,
    IsEditorMode: false,
    TrustedSkin: false,
    OverrideSkin: false,
    CompatibleWithClientSideChunkGen: false,
  };
  if (options.protocolVersion >= 2225) {
    payload.FilterProfanity = false;
    payload.ClientIsEditorCapable = false;
    payload.ClientEditorConnectionIntent = 0;
    payload.MaxViewDistance = 16;
    payload.MemoryTier = 3;
    payload.PlatformType = deviceOS === 1 || deviceOS === 2 ? 1 : 0;
  }

  return signJwt(payload, keys.privateKey, keys.publicKeyDer, {
    noTimestamp: true,
    header: { alg: 'ES384', x5u: keys.publicKeyDer },
  });
}

export interface LoginPacket {
  protocol_version: number;
  tokens: { identity: string; client: string };
}

export function buildLoginPacket(options: LoginOptions): LoginPacket {
  const client = buildUserChain(options);
  const chain =
    options.chain && options.chain.length > 0 ? options.chain : [buildIdentityChain(options)];

  const encodedChain = usesNewIdentityFields(options.protocolVersion)
    ? JSON.stringify({
        Certificate: JSON.stringify({ chain }),
        // 0 = Full (compte Xbox Live garanti par les services Minecraft),
        // 1 = Guest (invité écran partagé), 2 = auto-signé.
        AuthenticationType: options.chain && options.chain.length > 0 ? 0 : 2,
        Token: options.multiplayerToken ?? '',
      })
    : JSON.stringify({ chain });

  return { protocol_version: options.protocolVersion, tokens: { identity: encodedChain, client } };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Décrit le `cpk` du jeton multiplayer sans jamais journaliser le jeton. */
function describeCpk(token: string | undefined, keys: KeyPair): string {
  if (!token) return 'cpk=absent';
  try {
    const cpk = decodeJwt(token).payload.cpk;
    if (typeof cpk === 'string' && cpk.length > 0) {
      const der = base64Decode(cpk);
      const raw = der.length >= 97 ? der.subarray(der.length - 97) : der;
      return `cpk=chaîne(${der.length}o) cpk=notre-clé:${sameBytes(raw, keys.publicKey) ? 'oui' : 'NON'}`;
    }
    if (cpk && typeof cpk === 'object') {
      const jwk = cpk as { crv?: string; x?: string; y?: string };
      const matches =
        typeof jwk.x === 'string' &&
        typeof jwk.y === 'string' &&
        sameBytes(base64UrlDecode(jwk.x), keys.publicKey.subarray(1, 49)) &&
        sameBytes(base64UrlDecode(jwk.y), keys.publicKey.subarray(49));
      return `cpk=JWK(${jwk.crv ?? '?'}) cpk=notre-clé:${matches ? 'oui' : 'NON'}`;
    }
    return 'cpk=absent-du-jeton';
  } catch {
    return 'cpk=illisible';
  }
}

/**
 * Ligne de journal du login, sans secret : elle doit permettre de trancher
 * entre un jeton incohérent avec la chaîne, une chaîne qui ne porte pas
 * notre clé, un XUID divergent et une adresse inattendue, quand un Realm
 * ferme le canal sans répondre.
 */
export function describeLoginForLog(options: LoginOptions): string {
  const chain = options.chain ?? [];
  let chainState = 'chaîne=auto-signée';
  if (chain.length > 0) {
    try {
      const decoded = chain.map((token) => decodeJwt(token));
      const extra = decoded.find((token) => token.payload.extraData)?.payload.extraData;
      const carriesKey = decoded.some(
        (token) => String(token.payload.identityPublicKey ?? '') === options.keys.publicKeyDer,
      );
      const xuidMatches = extra ? String(extra.XUID ?? '') === String(options.profile.xuid ?? '') : false;
      chainState =
        `chaîne=${chain.length} extraData=${extra ? 'oui' : 'NON'} ` +
        `chaîne=notre-clé:${carriesKey ? 'oui' : 'NON'} xuid=profil:${xuidMatches ? 'oui' : 'NON'}`;
    } catch {
      chainState = `chaîne=${chain.length} illisible`;
    }
  }
  let tokenState = 'jeton=non';
  if (options.multiplayerToken) {
    try {
      const payload = decodeJwt(options.multiplayerToken).payload;
      const remaining =
        typeof payload.exp === 'number' ? `${Math.round((payload.exp - Date.now() / 1000) / 60)}min` : '?';
      tokenState = `jeton=oui exp=${remaining} iss=${payload.iss ? 'oui' : 'non'} ${describeCpk(options.multiplayerToken, options.keys)}`;
    } catch {
      tokenState = 'jeton=illisible';
    }
  }
  const authType = usesNewIdentityFields(options.protocolVersion) ? (chain.length > 0 ? 0 : 2) : 'ancien';
  return (
    `login · protocole=${options.protocolVersion} authType=${authType} ${chainState} ${tokenState} ` +
    `deviceOS=${options.deviceOS ?? 7} version=${gameVersionFor(options.protocolVersion, options.version)} ` +
    `adresse=${options.serverAddress}`
  );
}

export interface ServerHandshake {
  /** Clé publique du serveur (point P-384 non compressé). */
  serverPublicKey: Uint8Array;
  salt: Uint8Array;
  /** Clés de session dérivées. */
  secretKey: Uint8Array;
  iv: Uint8Array;
}

/** Vérifie `server_to_client_handshake` et dérive la clé de session. */
export function acceptServerHandshake(token: string, keys: KeyPair): ServerHandshake {
  const decoded = verifyJwtSignature(token);
  const saltText = decoded.payload.salt;
  if (typeof saltText !== 'string' || saltText.length === 0) throw new Error('handshake serveur sans sel');
  const salt = base64Decode(saltText);
  const peerPublicKey = (() => {
    const der = decoded.header.x5u as string;
    const derBytes = base64Decode(der);
    const raw = derBytes.subarray(derBytes.length - 97);
    if (raw[0] !== 0x04) throw new Error('clé publique serveur invalide');
    return Uint8Array.from(raw);
  })();
  const { secretKey, iv } = deriveSessionKeys(keys.privateKey, peerPublicKey, salt);
  return { serverPublicKey: peerPublicKey, salt, secretKey, iv };
}
