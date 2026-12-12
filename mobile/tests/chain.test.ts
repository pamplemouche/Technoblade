/**
 * Chaîne d'identité signée par Mojang, testée contre un vrai serveur HTTP local :
 * en-tête `XBL3.0`, clé publique présentée, chaîne relue.
 */

import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MULTIPLAYER_RELYING_PARTY, fetchMinecraftChain } from '../src/auth/mojang';
import { Account, MicrosoftAuth } from '../src/auth/microsoft';
import { decodeJwt, generateKeyPair, signJwt } from '../src/bedrock/crypto';
import { parseUuid } from '../src/bedrock/uuid';
import { buildLoginPacket } from '../src/bedrock/login';

interface Call {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const running: Server[] = [];

afterEach(async () => {
  await Promise.all(
    running.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function serve(handler: (call: Call) => { status: number; body: unknown } | undefined) {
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
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  running.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, calls };
}

/** Un jeton signé par « Mojang », qui porte la clé du client. */
function chainToken(publicKeyDer: string): string {
  const authority = generateKeyPair();
  return signJwt(
    {
      certificateAuthority: true,
      identityPublicKey: publicKeyDer,
      extraData: { identity: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', displayName: 'Blade', XUID: '2535405000000000' },
    },
    authority.privateKey,
    authority.publicKeyDer,
    { issuer: 'mojang', header: { alg: 'ES384', x5u: authority.publicKeyDer } },
  );
}

describe('chaîne Mojang', () => {
  it('présente la clé publique avec l’en-tête XBL3.0', async () => {
    const keys = generateKeyPair();
    const { base, calls } = await serve(() => ({ status: 200, body: { chain: [chainToken(keys.publicKeyDer)] } }));

    const chain = await fetchMinecraftChain({
      xstsToken: 'xsts-token',
      userHash: 'user-hash',
      keys,
      url: `${base}/authentication`,
    });

    expect(chain).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.authorization).toBe('XBL3.0 x=user-hash;xsts-token');
    expect(JSON.parse(calls[0].body).identityPublicKey).toBe(keys.publicKeyDer);
  });

  it('remet la racine Mojang en tête et valide extraData', async () => {
    const keys = generateKeyPair();
    const authority = generateKeyPair();
    const root = signJwt(
      { certificateAuthority: true, identityPublicKey: keys.publicKeyDer },
      authority.privateKey,
      authority.publicKeyDer,
      { issuer: 'Mojang', header: { alg: 'ES384', x5u: authority.publicKeyDer } },
    );
    const client = signJwt(
      {
        certificateAuthority: true,
        identityPublicKey: keys.publicKeyDer,
        extraData: {
          identity: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          displayName: 'Blade',
          XUID: '2535405000000000',
        },
      },
      authority.privateKey,
      authority.publicKeyDer,
      { issuer: 'Mojang', header: { alg: 'ES384', x5u: authority.publicKeyDer } },
    );
    const { base } = await serve(() => ({ status: 200, body: { chain: [client, root] } }));

    const chain = await fetchMinecraftChain({
      xstsToken: 't',
      userHash: 'u',
      keys,
      url: `${base}/authentication`,
    });

    expect(chain[0]).toBe(root);
    expect(chain[chain.length - 1]).toBe(client);
  });

  it('refuse une chaîne qui ne porte pas notre clé', async () => {
    const keys = generateKeyPair();
    const other = generateKeyPair();
    const { base } = await serve(() => ({ status: 200, body: { chain: [chainToken(other.publicKeyDer)] } }));

    await expect(
      fetchMinecraftChain({ xstsToken: 't', userHash: 'u', keys, url: `${base}/authentication` }),
    ).rejects.toThrow(/clé publique/);
  });

  it('traduit un 401 en reconnexion demandée', async () => {
    const keys = generateKeyPair();
    const { base } = await serve(() => ({ status: 401, body: { error: 'invalid_token' } }));

    await expect(
      fetchMinecraftChain({ xstsToken: 't', userHash: 'u', keys, url: `${base}/authentication` }),
    ).rejects.toThrow(/reconnectez/);
  });
});

describe('jeton XSTS pour Minecraft', () => {
  it('demande l’audience multiplayer, pas celle des Realms', async () => {
    const calls: Call[] = [];
    const auth = new MicrosoftAuth({
      endpoints: { xsts: 'http://127.0.0.1:1/xsts' },
      fetchImpl: async (input, init) => {
        calls.push({ method: 'POST', path: String(input), headers: {}, body: String(init?.body ?? '') });
        return new Response(
          JSON.stringify({
            Token: 'xsts-multiplayer',
            DisplayClaims: { xui: [{ uhs: 'user-hash', xid: '2535405000000000', gtg: 'Blade' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    const account: Account = {
      gamertag: 'Blade',
      xuid: '2535405000000000',
      userHash: 'user-hash',
      xstsToken: 'xsts-realms',
      xblToken: 'xbl-token',
      obtainedAt: Date.now(),
    };

    const token = await auth.xstsFor(MULTIPLAYER_RELYING_PARTY, account);

    expect(token.token).toBe('xsts-multiplayer');
    expect(token.userHash).toBe('user-hash');
    expect(JSON.parse(calls[0].body).RelyingParty).toBe(MULTIPLAYER_RELYING_PARTY);
    expect(JSON.parse(calls[0].body).Properties.UserTokens).toEqual(['xbl-token']);
  });
});

describe('login avec une chaîne signée', () => {
  it('présente la chaîne Mojang au lieu du jeton auto-signé', () => {
    const keys = generateKeyPair();
    const chain = [chainToken(keys.publicKeyDer)];
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', xuid: '2535405000000000' },
      keys,
      protocolVersion: 800,
      version: '1.21.70',
      serverAddress: 'realm.example:19132',
      chain,
    });

    const certificate = JSON.parse(JSON.parse(packet.tokens.identity).Certificate);
    expect(certificate.chain).toEqual(chain);
    expect(packet.tokens.client.split('.')).toHaveLength(3);
    const clientData = decodeJwt(packet.tokens.client).payload;
    expect(clientData.ClientRandomId).toBeGreaterThan(0);
    expect(clientData.DeviceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(clientData.SelfSignedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('normalise l’UUID et utilise le protocole négocié', () => {
    const keys = generateKeyPair();
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaaaaaabbbbccccddddeeeeeeee', xuid: 2535405000000000 as any },
      keys,
      protocolVersion: 671,
      version: '1.20.80',
      serverAddress: '2b2tpe.org:19132',
    });

    expect(packet.protocol_version).toBe(671);
    const identity = decodeJwt(JSON.parse(packet.tokens.identity).chain[0]).payload;
    expect(parseUuid(identity.extraData.identity)).toHaveLength(16);
    expect(identity.extraData.XUID).toBe('2535405000000000');
  });

  it('retombe sur un jeton auto-signé hors ligne', () => {
    const keys = generateKeyPair();
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      keys,
      protocolVersion: 800,
      version: '1.21.70',
      serverAddress: '127.0.0.1:19132',
    });

    const certificate = JSON.parse(JSON.parse(packet.tokens.identity).Certificate);
    expect(certificate.chain).toHaveLength(1);
    const identity = decodeJwt(certificate.chain[0]);
    expect(identity.payload.certificateAuthority).toBe(true);
    expect(identity.payload.identityPublicKey).toBe(keys.publicKeyDer);
  });

  it('aligne GameVersion sur le protocole 2259 du Realm 1.26.70', () => {
    const keys = generateKeyPair();
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      keys,
      protocolVersion: 2259,
      version: '1.26.51',
      serverAddress: 'https://123456:0',
      deviceOS: 1,
    });

    const clientData = decodeJwt(packet.tokens.client).payload;
    expect(packet.protocol_version).toBe(2259);
    expect(clientData.GameVersion).toBe('1.26.70');
    // Android : hex minuscule de 32 caractères, pas un UUID avec tirets.
    expect(clientData.DeviceId).toMatch(/^[0-9a-f]{32}$/);
    expect(clientData.DeviceOS).toBe(1);
    expect(clientData.SelfSignedId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('envoie SkinData en RGBA brut, pas en PNG', () => {
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      keys: generateKeyPair(),
      protocolVersion: 2259,
      version: '1.26.70',
      serverAddress: 'https://123456:0:0',
      deviceOS: 2,
    });

    const clientData = decodeJwt(packet.tokens.client).payload;
    const skin = Buffer.from(String(clientData.SkinData), 'base64');
    // Le serveur construit le Skin depuis ces octets : largeur × hauteur × 4,
    // sans en-tête PNG (signature 89 50 4E 47).
    expect(skin).toHaveLength(
      Number(clientData.SkinImageWidth) * Number(clientData.SkinImageHeight) * 4,
    );
    expect([...skin.subarray(0, 4)]).not.toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('génère le DeviceId au format attendu par iOS et Xbox', () => {
    const keys = generateKeyPair();
    const ios = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      keys,
      protocolVersion: 2225,
      version: '1.26.60',
      serverAddress: 'https://123456:0',
      deviceOS: 2,
    });
    const xbox = buildLoginPacket({
      profile: { name: 'Blade', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      keys,
      protocolVersion: 2225,
      version: '1.26.60',
      serverAddress: 'https://123456:0',
      deviceOS: 13,
    });

    expect(decodeJwt(ios.tokens.client).payload.DeviceId).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    expect(decodeJwt(xbox.tokens.client).payload.DeviceId).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });
});
