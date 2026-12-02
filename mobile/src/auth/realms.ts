/**
 * Realms **Bedrock** : liste et adresse de connexion.
 *
 * Porté de `Realms.swift`. L'API `pocket.realms.minecraft.net` exige l'en-tête
 * `client-version` (sans lui : 400) et un jeton XSTS pris avec l'audience
 * `https://pocket.realms.minecraft.net/`. L'autorisation n'est pas un `Bearer`
 * OAuth : c'est `XBL3.0 x=<user-hash>;<XSTS>`, avec le hash Xbox et non le XUID.
 */

import { Account, DEFAULT_ENDPOINTS } from './microsoft';

export const REALMS_CLIENT_VERSION = '1.21.1';

export interface Realm {
  id: string;
  name: string;
  state: string;
  playerCount: number;
  maxPlayers: number;
  address?: string;
}

export class RealmsError extends Error {
  code: 'unauthorized' | 'server' | 'malformed' | 'address';

  constructor(code: RealmsError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class RealmsClient {
  private readonly baseUrl: string;
  private readonly clientVersion: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: { baseUrl?: string; clientVersion?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_ENDPOINTS.realmsBase;
    this.clientVersion = options.clientVersion ?? REALMS_CLIENT_VERSION;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private headers(account: Account): Record<string, string> {
    if (!account.userHash || !account.xstsToken) {
      throw new RealmsError('unauthorized', 'Jeton Realms incomplet : reconnectez le compte Microsoft.');
    }
    return {
      authorization: `XBL3.0 x=${account.userHash};${account.xstsToken}`,
      'client-version': this.clientVersion,
      'user-agent': 'MCPE/UWP',
      accept: 'application/json',
    };
  }

  async list(account: Account): Promise<Realm[]> {
    const response = await this.fetchImpl(`${this.baseUrl}/worlds`, {
      method: 'GET',
      headers: this.headers(account),
    });
    const text = await response.text();
    if (response.status === 401) {
      throw new RealmsError('unauthorized', 'Jeton Realms refusé (401) : reconnectez le compte Microsoft.');
    }
    if (!response.ok) throw new RealmsError('server', `Realms ${response.status} : ${text.slice(0, 200)}`);

    let body: { servers?: any[]; worlds?: any[] };
    try {
      body = JSON.parse(text);
    } catch {
      throw new RealmsError('malformed', 'réponse Realms illisible');
    }
    const entries = body.servers ?? body.worlds ?? [];
    return entries.flatMap((entry) => {
      const id = entry?.id ?? entry?.worldId;
      if (id === undefined || id === null) return [];
      return [
        {
          id: String(id),
          name: String(entry.name ?? `Realm ${id}`),
          state: String(entry.state ?? 'UNKNOWN'),
          playerCount: Number(entry.playerCount ?? entry.players?.online ?? 0),
          maxPlayers: Number(entry.maxPlayers ?? entry.players?.max ?? 10),
          address: typeof entry.address === 'string' && entry.address ? entry.address : undefined,
        },
      ];
    });
  }

  /** Un Realm n'accepte des joueurs qu'en état OPEN. */
  static isJoinable(realm: Realm): boolean {
    return realm.state === 'OPEN';
  }

  /**
   * Adresse `hôte:port` du Realm Bedrock. L'API refuse quand le Realm est fermé :
   * on affiche l'erreur plutôt que d'inventer une adresse.
   */
  async joinAddress(account: Account, realm: Realm): Promise<string> {
    if (realm.address && realm.address.length > 0) return realm.address;
    if (!RealmsClient.isJoinable(realm)) {
      throw new RealmsError('address', `Realm « ${realm.name} » fermé (état ${realm.state}).`);
    }

    const response = await this.fetchImpl(`${this.baseUrl}/worlds/${encodeURIComponent(realm.id)}/join`, {
      method: 'GET',
      headers: this.headers(account),
    });
    const text = await response.text();
    if (response.status === 401) {
      throw new RealmsError('unauthorized', 'Jeton Realms refusé (401) : reconnectez le compte Microsoft.');
    }
    if (!response.ok) {
      throw new RealmsError('address', `Adresse du Realm indisponible (${response.status}) : ${text.slice(0, 160)}`);
    }
    let body: { address?: string; host?: string; port?: number; networkProtocol?: string };
    try {
      body = JSON.parse(text);
    } catch {
      throw new RealmsError('malformed', 'réponse de jointure illisible');
    }
    const protocol = body.networkProtocol ?? 'DEFAULT';
    if (protocol !== 'DEFAULT') {
      throw new RealmsError(
        'address',
        `Le Realm « ${realm.name} » utilise ${protocol} ; ce client ne sait se connecter qu’en RakNet (DEFAULT).`
      );
    }
    if (body.address) return body.address;
    if (body.host) return body.port ? `${body.host}:${body.port}` : body.host;
    throw new RealmsError('address', 'Réponse de jointure sans adresse.');
  }
}
