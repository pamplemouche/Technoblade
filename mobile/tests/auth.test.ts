/**
 * Connexion Microsoft et Realms Bedrock, contre un **vrai** serveur HTTP local :
 * les requêtes, les en-têtes et les corps sont vérifiés tels qu'ils partent.
 */

import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Account,
  AuthError,
  DEFAULT_ENDPOINTS,
  MULTIPLAYER_RELYING_PARTY,
  MicrosoftAuth,
  XBOX_PROFILE_RELYING_PARTY,
} from '../src/auth/microsoft';
import { RealmsClient, RealmsError } from '../src/auth/realms';

interface Call {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

type Handler = (call: Call) => { status: number; body: unknown; headers?: Record<string, string> } | undefined;

const running: Server[] = [];

afterEach(async () => {
  await Promise.all(
    running.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function serve(handler: Handler): Promise<{ base: string; calls: Call[] }> {
  const calls: Call[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      const call: Call = { method: request.method ?? 'GET', path: request.url ?? '/', headers: request.headers, body };
      calls.push(call);
      const answer = handler(call);
      if (!answer) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      response.writeHead(answer.status, { 'content-type': 'application/json', ...(answer.headers ?? {}) });
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  running.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, calls };
}

function endpointsFor(base: string) {
  return {
    deviceCode: `${base}/devicecode`,
    token: `${base}/token`,
    xboxUserAuth: `${base}/xbl`,
    xsts: `${base}/xsts`,
    realmsBase: `${base}/realms`,
    playfabLogin: `${base}/playfab`,
    playfabRelyingParty: `${base}/playfab-rp/`,
    servicesSession: `${base}/services`,
    multiplayerSession: `${base}/multiplayer`,
    profileSettings: `${base}/profile`,
  };
}

const TOKENS = {
  xbl: { Token: 'xbl-token', DisplayClaims: { xui: [{ uhs: 'user-hash', gtg: 'Blade', xid: '2535405000000000' }] } },
  xsts: { Token: 'xsts-token', DisplayClaims: { xui: [{ uhs: 'user-hash', gtg: 'Blade', xid: '2535405000000000' }] } },
};

function fullLogin(base: string) {
  return serve((call) => {
    if (call.path === '/devicecode') {
      return {
        status: 200,
        body: {
          device_code: 'dev-code',
          user_code: 'ABCD-1234',
          verification_uri: 'https://microsoft.com/link',
          expires_in: 900,
          interval: 5,
          message: 'Saisissez ABCD-1234',
        },
      };
    }
    if (call.path === '/token') {
      if (call.body.includes('grant_type=refresh_token')) {
        return { status: 200, body: { access_token: 'ms-refreshed', refresh_token: 'refresh-2' } };
      }
      return { status: 200, body: { access_token: 'ms-token', refresh_token: 'refresh-1' } };
    }
    if (call.path === '/xbl') return { status: 200, body: TOKENS.xbl };
    if (call.path === '/xsts') return { status: 200, body: TOKENS.xsts };
    return undefined;
  });
}

describe('MicrosoftAuth — code d’appareil', () => {
  it('demande un code avec le client public et la portée Xbox', async () => {
    const { base, calls } = await fullLogin('');
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const code = await auth.startDeviceCode();

    expect(code).toMatchObject({ deviceCode: 'dev-code', userCode: 'ABCD-1234', interval: 5, expiresIn: 900 });
    const form = new URLSearchParams(calls[0].body);
    expect(form.get('client_id')).toBe('00000000402b5328');
    expect(form.get('scope')).toBe('service::user.auth.xboxlive.com::MBI_SSL');
    expect(form.get('response_type')).toBe('device_code');
  });

  it('demande le code à Live Connect, pas à Entra ID', () => {
    // Entra ID ne connaît pas le client des lanceurs Minecraft : il répond
    // « AADSTS700016 : application introuvable » et la connexion échoue.
    expect(DEFAULT_ENDPOINTS.deviceCode).toBe('https://login.live.com/oauth20_connect.srf');
    expect(DEFAULT_ENDPOINTS.token).toBe('https://login.live.com/oauth20_token.srf');
  });

  it('explique un refus d’Entra ID au lieu d’afficher le JSON brut', async () => {
    const { base } = await serve((call) => {
      if (call.path === '/devicecode') {
        return {
          status: 400,
          body: {
            error: 'unauthorized_client',
            error_description:
              "AADSTS700016: Application with identifier '00000000402b5328' was not found.\r\nTrace ID: abc",
          },
        };
      }
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    await expect(auth.startDeviceCode()).rejects.toThrow(/AADSTS700016.*Live Connect/);
  });

  it('reste en attente tant que le joueur n’a pas validé le code', async () => {
    const { base } = await serve((call) => {
      if (call.path === '/token') return { status: 400, body: { error: 'authorization_pending' } };
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });
    expect(await auth.poll('dev-code')).toEqual({ status: 'pending' });
  });

  it('échange le jeton Microsoft contre un compte Xbox (XBL puis XSTS)', async () => {
    const { base, calls } = await fullLogin('');
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const state = await auth.poll('dev-code');

    expect(state.status).toBe('connected');
    const account = state.status === 'connected' ? state.account : null;
    expect(account).toMatchObject({
      gamertag: 'Blade',
      xuid: '2535405000000000',
      userHash: 'user-hash',
      xstsToken: 'xsts-token',
      refreshToken: 'refresh-1',
    });

    const xbl = JSON.parse(calls.find((call) => call.path === '/xbl')!.body);
    expect(xbl.Properties.RpsTicket).toBe('d=ms-token');
    expect(xbl.Properties.SiteName).toBe('user.auth.xboxlive.com');

    const xstsCalls = calls.filter((call) => call.path === '/xsts').map((call) => JSON.parse(call.body));
    expect(xstsCalls).toHaveLength(2);
    for (const xsts of xstsCalls) expect(xsts.Properties.UserTokens).toEqual(['xbl-token']);
    // L'audience Realms ouvre `pocket.realms` ; celle de multiplayer porte
    // les claims d'identité (XUID/Gamertag).
    expect(xstsCalls.map((xsts) => xsts.RelyingParty)).toEqual(
      expect.arrayContaining([`${base}/realms/`, MULTIPLAYER_RELYING_PARTY]),
    );
  });

  it('bascule de RpsTicket d= vers t= quand Xbox Live refuse le premier', async () => {
    let xblCalls = 0;
    const { base, calls } = await serve((call) => {
      if (call.path === '/token') return { status: 200, body: { access_token: 'ms-token' } };
      if (call.path === '/xbl') {
        xblCalls += 1;
        return xblCalls === 1 ? { status: 401, body: {} } : { status: 200, body: TOKENS.xbl };
      }
      if (call.path === '/xsts') return { status: 200, body: TOKENS.xsts };
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const account = await auth.authenticate('ms-token');

    expect(account).toMatchObject({ gamertag: 'Blade', xuid: '2535405000000000' });
    const tickets = calls.filter((call) => call.path === '/xbl').map((call) => JSON.parse(call.body).Properties.RpsTicket);
    expect(tickets).toEqual(['d=ms-token', 't=ms-token']);
  });

  it('complète XUID et Gamertag via profile.xboxlive.com si XSTS les omet', async () => {
    const noIdentity = { Token: 'xsts-token', DisplayClaims: { xui: [{ uhs: 'user-hash' }] } };
    const { base, calls } = await serve((call) => {
      if (call.path === '/token') return { status: 200, body: { access_token: 'ms-token' } };
      if (call.path === '/xbl') {
        return { status: 200, body: { Token: 'xbl-token', DisplayClaims: { xui: [{ uhs: 'user-hash' }] } } };
      }
      if (call.path === '/xsts') return { status: 200, body: noIdentity };
      if (call.path === '/profile?settings=Gamertag') {
        return {
          status: 200,
          body: {
            profileUsers: [{ id: '2535405000000000', settings: [{ id: 'Gamertag', value: 'Blade' }] }],
          },
        };
      }
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const account = await auth.authenticate('ms-token');

    expect(account).toMatchObject({ gamertag: 'Blade', xuid: '2535405000000000' });
    const profile = calls.find((call) => call.path === '/profile?settings=Gamertag');
    expect(profile?.headers.authorization).toBe('XBL3.0 x=user-hash;xsts-token');
    expect(profile?.headers['x-xbl-contract-version']).toBe('2');
  });

  it('redemande un XSTS profil quand profile.xboxlive.com refuse l’audience multiplayer', async () => {
    let profileCalls = 0;
    const noIdentity = { Token: 'xsts-token', DisplayClaims: { xui: [{ uhs: 'user-hash' }] } };
    const { base, calls } = await serve((call) => {
      if (call.path === '/token') return { status: 200, body: { access_token: 'ms-token' } };
      if (call.path === '/xbl') {
        return { status: 200, body: { Token: 'xbl-token', DisplayClaims: { xui: [{ uhs: 'user-hash' }] } } };
      }
      if (call.path === '/xsts') {
        return { status: 200, body: { ...noIdentity, Token: `xsts-${calls.filter((c) => c.path === '/xsts').length}` } };
      }
      if (call.path === '/profile?settings=Gamertag') {
        profileCalls += 1;
        if (profileCalls === 1) return { status: 401, body: {} };
        return {
          status: 200,
          body: {
            profileUsers: [{ id: '2535405000000000', settings: [{ id: 'Gamertag', value: 'Blade' }] }],
          },
        };
      }
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const account = await auth.authenticate('ms-token');

    expect(account).toMatchObject({ gamertag: 'Blade', xuid: '2535405000000000' });
    const profileXsts = calls
      .filter((call) => call.path === '/xsts')
      .map((call) => JSON.parse(call.body))
      .find((body) => body.RelyingParty === XBOX_PROFILE_RELYING_PARTY);
    expect(profileXsts).toBeTruthy();
  });

  it('explique un code expiré et un refus du joueur', async () => {
    const { base } = await serve((call) =>
      call.path === '/token' ? { status: 400, body: { error: 'expired_token' } } : undefined,
    );
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });
    const state = await auth.poll('dev-code');
    expect(state).toEqual({ status: 'failed', message: 'Code expiré, recommencez la connexion.' });
  });

  it('traduit l’absence de profil Xbox (XErr 2148916233)', async () => {
    const { base } = await serve((call) => {
      if (call.path === '/token') return { status: 200, body: { access_token: 'ms-token' } };
      if (call.path === '/xbl') return { status: 200, body: TOKENS.xbl };
      if (call.path === '/xsts') return { status: 401, body: { XErr: 2148916233 } };
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    await expect(auth.poll('dev-code')).rejects.toMatchObject({
      code: 'server',
      message: expect.stringContaining('profil Xbox'),
    });
  });

  it('renouvelle le jeton sans redemander de code', async () => {
    const { base, calls } = await fullLogin('');
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const renewed = await auth.refresh('refresh-1');

    expect(renewed.refreshToken).toBe('refresh-2');
    expect(renewed.xstsToken).toBe('xsts-token');
    const form = new URLSearchParams(calls.find((call) => call.path === '/token')!.body);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('refresh-1');
  });

  it('obtient le jeton multiplayer NetherNet lié à la clé publique', async () => {
    const { base, calls } = await serve((call) => {
      if (call.path === '/xsts') return { status: 200, body: TOKENS.xsts };
      if (call.path === '/playfab') return { status: 200, body: { data: { SessionTicket: 'playfab-ticket' } } };
      if (call.path === '/services') {
        return { status: 200, body: { result: { authorizationHeader: 'mc-token' } } };
      }
      if (call.path === '/multiplayer') return { status: 200, body: { result: { signedToken: 'signed-token' } } };
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    const token = await auth.multiplayerToken({ ...ACCOUNT, xblToken: 'xbl-token' }, 'PUBLIC-KEY');

    expect(token).toBe('signed-token');
    const xsts = JSON.parse(calls.find((call) => call.path === '/xsts')!.body);
    expect(xsts.RelyingParty).toBe(`${base}/playfab-rp/`);
    const playfab = JSON.parse(calls.find((call) => call.path === '/playfab')!.body);
    expect(playfab.XboxToken).toBe('XBL3.0 x=user-hash;xsts-token');
    const services = JSON.parse(calls.find((call) => call.path === '/services')!.body);
    expect(services.user).toEqual({ token: 'playfab-ticket', tokenType: 'PlayFab' });
    expect(services.device.treatmentOverrides).toBeUndefined();
    const multiplayer = calls.find((call) => call.path === '/multiplayer')!;
    expect(multiplayer.headers.authorization).toBe('mc-token');
    expect(JSON.parse(multiplayer.body)).toEqual({ publicKey: 'PUBLIC-KEY' });
  });

  it('demande le traitement legacy du signaling Realms', async () => {
    const { base, calls } = await serve((call) => {
      if (call.path === '/xsts') return { status: 200, body: TOKENS.xsts };
      if (call.path === '/playfab') return { status: 200, body: { data: { SessionTicket: 'playfab-ticket' } } };
      if (call.path === '/services') {
        return { status: 200, body: { result: { authorizationHeader: 'mc-token' } } };
      }
      return undefined;
    });
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });

    await auth.bedrockServicesToken({ ...ACCOUNT, xblToken: 'xbl-token' }, {
      treatments: ['mc-signaling-usewebsockets'],
    });

    const services = JSON.parse(calls.find((call) => call.path === '/services')!.body);
    expect(services.device.treatmentOverrides).toEqual(['mc-signaling-usewebsockets']);
  });

  it('signale un jeton de rafraîchissement refusé', async () => {
    const { base } = await serve((call) =>
      call.path === '/token' ? { status: 400, body: { error: 'invalid_grant' } } : undefined,
    );
    const auth = new MicrosoftAuth({ endpoints: endpointsFor(base) });
    await expect(auth.refresh('vieux')).rejects.toBeInstanceOf(AuthError);
  });
});

const ACCOUNT: Account = {
  gamertag: 'Blade',
  xuid: '2535405000000000',
  userHash: 'user-hash',
  xstsToken: 'xsts-token',
  refreshToken: 'refresh-1',
  obtainedAt: Date.now(),
};

describe('RealmsClient — Realms Bedrock', () => {
  it('liste les Realms avec le jeton XSTS et la version du client', async () => {
    const { base, calls } = await serve((call) =>
      call.path === '/realms/worlds'
        ? {
            status: 200,
            body: {
              servers: [
                { id: 1234, name: 'Ferme du Blade', state: 'OPEN', playerCount: 2, maxPlayers: 10 },
                { id: 5678, name: 'Hiver', state: 'CLOSED' },
              ],
            },
          }
        : undefined,
    );
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    const list = await client.list(ACCOUNT);

    expect(list).toEqual([
      { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 2, maxPlayers: 10, address: undefined },
      { id: '5678', name: 'Hiver', state: 'CLOSED', playerCount: 0, maxPlayers: 10, address: undefined },
    ]);
    expect(calls[0].headers.authorization).toBe('XBL3.0 x=user-hash;xsts-token');
    expect(calls[0].headers['client-version']).toBe('1.26.60');
  });

  it('résout l’adresse d’un Realm ouvert', async () => {
    const { base, calls } = await serve((call) =>
      call.path === '/realms/worlds/1234/join' ? { status: 200, body: { address: '51.79.1.2:19132' } } : undefined,
    );
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    const address = await client.joinAddress(ACCOUNT, {
      id: '1234',
      name: 'Ferme du Blade',
      state: 'OPEN',
      playerCount: 0,
      maxPlayers: 10,
    });

    expect(address).toBe('51.79.1.2:19132');
    expect(calls[0].method).toBe('GET');
  });

  it('attend le réveil d’un Realm endormi (503 puis 200)', async () => {
    let attempts = 0;
    const { base, calls } = await serve((call) => {
      if (call.path !== '/realms/worlds/1234/join') return undefined;
      attempts += 1;
      if (attempts === 1) {
        return { status: 503, body: { errorMsg: 'starting' }, headers: { 'retry-after': '0' } };
      }
      if (attempts === 2) return { status: 503, body: { errorMsg: 'starting' } };
      return { status: 200, body: { address: '51.79.1.2:19132' } };
    });
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const statuses: string[] = [];
    const logs: string[] = [];
    const delays: number[] = [];

    const join = await client.join(
      ACCOUNT,
      { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 0, maxPlayers: 10 },
      {
        onStatus: (status) => statuses.push(status),
        onLog: (line) => logs.push(line),
        sleep: async (ms) => {
          delays.push(ms);
        },
        retryDelayMs: 1,
      },
    );

    expect(join).toEqual({ protocol: 'DEFAULT', address: '51.79.1.2:19132' });
    expect(attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(statuses).toEqual([
      'Réveil du Realm (503), nouvelle tentative dans 0s...',
      'Réveil du Realm (503), nouvelle tentative dans 1s...',
    ]);
    expect(logs).toEqual([
      'Réveil du Realm (503), nouvelle tentative dans 0s...',
      'Réveil du Realm (503), nouvelle tentative dans 1s...',
      'Realms · join 1234 : address=51.79.1.2:19132 networkProtocol=DEFAULT',
    ]);
    expect(delays).toEqual([0, 1]);
    expect(calls[0].headers['accept-language']).toContain('fr-FR');
    expect(calls[0].headers['client-version']).toBe('1.26.60');
  });

  it('utilise 5 s par défaut quand Retry-After est absent', async () => {
    let attempts = 0;
    const { base } = await serve((call) => {
      if (call.path !== '/realms/worlds/1234/join') return undefined;
      attempts += 1;
      return attempts === 1
        ? { status: 503, body: { errorMsg: 'starting' } }
        : { status: 200, body: { address: '51.79.1.2:19132' } };
    });
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const delays: number[] = [];
    const logs: string[] = [];

    await client.join(
      ACCOUNT,
      { id: '1234', name: 'Ferme du Blade', state: 'CLOSED', playerCount: 0, maxPlayers: 10 },
      {
        sleep: async (ms) => {
          delays.push(ms);
        },
        onLog: (line) => logs.push(line),
      },
    );

    expect(delays).toEqual([5_000]);
    expect(logs[0]).toBe('Réveil du Realm (503), nouvelle tentative dans 5s...');
  });

  it('réessaie au plus 12 fois par défaut', async () => {
    const { base, calls } = await serve(() => ({ status: 503, body: { errorMsg: 'starting' } }));
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    await expect(
      client.join(
        ACCOUNT,
        { id: '1234', name: 'Ferme du Blade', state: 'CLOSED', playerCount: 0, maxPlayers: 10 },
        { sleep: async () => undefined, retryDelayMs: 0 },
      ),
    ).rejects.toThrow(/12 tentatives/);
    expect(calls).toHaveLength(12);
  });

  it('ignore une adresse de liste potentiellement périmée et interroge /join', async () => {
    let attempts = 0;
    const { base, calls } = await serve((call) => {
      if (call.path !== '/realms/worlds/1234/join') return undefined;
      attempts += 1;
      return attempts === 1 ? { status: 503, body: {} } : { status: 200, body: { address: '51.79.1.2:19132' } };
    });
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    const join = await client.join(
      ACCOUNT,
      { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 0, maxPlayers: 10, address: '10.0.0.1:19132' },
      { sleep: async () => undefined, retryDelayMs: 0 },
    );

    expect(join.address).toBe('51.79.1.2:19132');
    expect(calls).toHaveLength(2);
  });

  it('réessaie quand la jointure répond 200 sans adresse', async () => {
    let attempts = 0;
    const { base } = await serve((call) => {
      if (call.path !== '/realms/worlds/1234/join') return undefined;
      attempts += 1;
      return attempts === 1 ? { status: 200, body: {} } : { status: 200, body: { address: '51.79.1.2:19132' } };
    });
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const statuses: string[] = [];

    const join = await client.join(
      ACCOUNT,
      { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 0, maxPlayers: 10 },
      { onStatus: (status) => statuses.push(status), sleep: async () => undefined, retryDelayMs: 0 },
    );

    expect(join.address).toBe('51.79.1.2:19132');
    expect(attempts).toBe(2);
    expect(statuses).toEqual(['Réveil du Realm (200), nouvelle tentative dans 0s...']);
  });

  it('abandonne proprement après la fenêtre de réveil', async () => {
    const { base, calls } = await serve(() => ({ status: 503, body: { errorMsg: 'starting' } }));
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    await expect(
      client.join(
        ACCOUNT,
        { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 0, maxPlayers: 10 },
        { maxAttempts: 3, sleep: async () => undefined, retryDelayMs: 0 },
      ),
    ).rejects.toThrow(/ne s’est pas réveillé/);
    expect(calls).toHaveLength(3);
  });

  it('décrit un Realm NetherNet sans le confondre avec RakNet', async () => {
    const { base } = await serve((call) =>
      call.path === '/realms/worlds/1234/join'
        ? {
            status: 200,
            body: {
              address: '00000000-0000-4000-8000-000000000000',
              networkProtocol: 'NETHERNET_JSONRPC',
              sessionRegionData: { regionName: 'eu-west' },
            },
          }
        : undefined,
    );
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    const join = await client.join(ACCOUNT, {
      id: '1234',
      name: 'Ferme du Blade',
      state: 'OPEN',
      playerCount: 0,
      maxPlayers: 10,
    });

    expect(join).toMatchObject({
      protocol: 'NETHERNET_JSONRPC',
      networkId: '00000000-0000-4000-8000-000000000000',
      signalProtocol: 'jsonrpc',
    });
  });

  it('retire le port de l’identifiant NetherNet et journalise la jointure', async () => {
    const { base } = await serve((call) =>
      call.path === '/realms/worlds/1234/join'
        ? {
            status: 200,
            body: {
              address: '123456789:19132',
              networkProtocol: 'NETHERNET_JSONRPC',
            },
          }
        : undefined,
    );
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const logs: string[] = [];

    const join = await client.join(
      ACCOUNT,
      { id: '1234', name: 'Ferme du Blade', state: 'OPEN', playerCount: 0, maxPlayers: 10 },
      { onLog: (line) => logs.push(line) },
    );

    expect(join).toMatchObject({ protocol: 'NETHERNET_JSONRPC', networkId: '123456789' });
    expect(logs[0]).toContain('address=123456789:19132');
    expect(logs[0]).toContain('networkProtocol=NETHERNET_JSONRPC');
  });

  it('accepte un Realm servi en NetherNet legacy', async () => {
    const { base } = await serve((call) =>
      call.path === '/realms/worlds/1234/join'
        ? { status: 200, body: { address: '123456789', networkProtocol: 'NETHERNET' } }
        : undefined,
    );
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const realm = {
      id: '1234',
      name: 'Ferme du Blade',
      state: 'OPEN',
      playerCount: 0,
      maxPlayers: 10,
    };

    await expect(client.join(ACCOUNT, realm)).resolves.toMatchObject({
      protocol: 'NETHERNET',
      networkId: '123456789',
      signalProtocol: 'legacy',
    });
    await expect(client.joinAddress(ACCOUNT, realm)).rejects.toThrow(/NETHERNET/);
  });

  it('réveille un Realm CLOSED au lieu de le refuser', async () => {
    let attempts = 0;
    const { base, calls } = await serve((call) => {
      if (call.path !== '/realms/worlds/5678/join') return undefined;
      attempts += 1;
      return attempts === 1
        ? { status: 503, body: { errorMsg: 'starting' }, headers: { 'retry-after': '0' } }
        : { status: 200, body: { address: '51.79.1.2:19132' } };
    });
    const client = new RealmsClient({ baseUrl: `${base}/realms` });
    const realm = { id: '5678', name: 'Hiver', state: 'CLOSED', playerCount: 0, maxPlayers: 10 };

    expect(RealmsClient.isJoinable(realm)).toBe(true);
    await expect(
      client.joinAddress(ACCOUNT, realm, { sleep: async () => undefined }),
    ).resolves.toBe('51.79.1.2:19132');
    expect(calls).toHaveLength(2);
  });

  it('signale un jeton refusé (401)', async () => {
    const { base } = await serve(() => ({ status: 401, body: { errorMsg: 'unauthorized' } }));
    const client = new RealmsClient({ baseUrl: `${base}/realms` });

    await expect(client.list(ACCOUNT)).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
