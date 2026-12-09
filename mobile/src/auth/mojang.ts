/**
 * Chaîne d'identité signée par Mojang, exigée par les serveurs officiels et les
 * Realms.
 *
 * Un serveur hors ligne accepte une chaîne auto-signée ; un Realm, non : il
 * vérifie la signature de `multiplayer.minecraft.net`. On présente donc notre
 * clé publique P-384 à ce service, avec l'en-tête `XBL3.0` du jeton XSTS pris
 * pour l'audience `https://multiplayer.minecraft.net/`, et il renvoie la chaîne.
 *
 * Le jeton de données du login reste signé par notre clé : c'est la
 * `identityPublicKey` de la chaîne qui fait le lien.
 */

import { KeyPair, decodeJwt } from '../bedrock/crypto';
import { parseUuid } from '../bedrock/uuid';
import { MULTIPLAYER_RELYING_PARTY } from './microsoft';

export { MULTIPLAYER_RELYING_PARTY };
export const MULTIPLAYER_AUTH_URL = 'https://multiplayer.minecraft.net/authentication';

export class MinecraftAuthError extends Error {
  code: 'unauthorized' | 'server' | 'malformed';

  constructor(code: MinecraftAuthError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ChainRequest {
  xstsToken: string;
  userHash: string;
  keys: KeyPair;
  url?: string;
  fetchImpl?: FetchLike;
}

/** Renvoie les jetons de la chaîne, du plus ancien au plus récent. */
export async function fetchMinecraftChain(request: ChainRequest): Promise<string[]> {
  const url = request.url ?? MULTIPLAYER_AUTH_URL;
  const fetchImpl: FetchLike = request.fetchImpl ?? ((input, init) => fetch(input, init));

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `XBL3.0 x=${request.userHash};${request.xstsToken}`,
      'content-type': 'application/json',
      'user-agent': 'MCPE/UWP',
      accept: 'application/json',
    },
    body: JSON.stringify({ identityPublicKey: request.keys.publicKeyDer }),
  });
  const text = await response.text();

  if (response.status === 401) {
    throw new MinecraftAuthError('unauthorized', 'Jeton Xbox refusé par Minecraft (401) : reconnectez le compte.');
  }
  if (!response.ok) {
    throw new MinecraftAuthError('server', `Minecraft ${response.status} : ${text.slice(0, 200)}`);
  }

  let body: { chain?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    throw new MinecraftAuthError('malformed', 'réponse de chaîne illisible');
  }
  if (!Array.isArray(body.chain) || body.chain.length === 0) {
    throw new MinecraftAuthError('malformed', 'chaîne d’identité absente');
  }
  const chain = body.chain.filter((token): token is string => typeof token === 'string' && token.length > 0);
  if (chain.length !== body.chain.length) {
    throw new MinecraftAuthError('malformed', 'chaîne d’identité invalide');
  }

  // Le dernier jeton doit porter la clé qu'on vient de présenter : c'est elle
  // qui signera le jeton de données du login.
  const last = decodeJwt(chain[chain.length - 1]);
  if (String(last.payload.identityPublicKey ?? '') !== request.keys.publicKeyDer) {
    throw new MinecraftAuthError('malformed', 'la chaîne ne porte pas notre clé publique');
  }

  const decoded = chain.map((token) => decodeJwt(token));
  const withExtraData = decoded.find((token) => token.payload.extraData);
  const extra = withExtraData?.payload.extraData;
  if (!extra || typeof extra !== 'object') {
    throw new MinecraftAuthError('malformed', 'extraData absent de la chaîne Mojang');
  }
  try {
    parseUuid(String(extra.identity ?? ''));
  } catch {
    throw new MinecraftAuthError('malformed', 'identité UUID invalide dans extraData');
  }
  if (typeof extra.displayName !== 'string' || extra.displayName.length === 0) {
    throw new MinecraftAuthError('malformed', 'displayName absent de extraData');
  }
  if (typeof extra.XUID !== 'string' || extra.XUID.length === 0) {
    throw new MinecraftAuthError('malformed', 'XUID absent de extraData');
  }

  // Mojang renvoie normalement la racine en premier ; si un proxy la place
  // ailleurs, on remet la première autorité sans extraData en tête.
  const rootIndex = decoded.findIndex((token) => token.payload.certificateAuthority === true && !token.payload.extraData);
  if (rootIndex > 0) {
    const clientIndex = decoded.findIndex((token) => token.payload.extraData);
    const rest = chain.filter((_, index) => index !== rootIndex && index !== clientIndex);
    return [chain[rootIndex], ...rest, ...(clientIndex >= 0 ? [chain[clientIndex]] : [])];
  }
  return chain;
}
