import { p384 } from '@noble/curves/nist.js';
import { describe, expect, it } from 'vitest';
import { base64Decode, base64UrlDecode, base64UrlEncode, generateKeyPair, signJwt } from '../src/bedrock/crypto';
import { buildLoginPacket, describeLoginForLog } from '../src/bedrock/login';
import {
  attachIdentity,
  extractFingerprints,
  fingerprintsPayload,
  verifyServerIdentity,
} from '../src/bedrock/nethernetIdentity';
import { NetherNetAssembler, fragmentMessage, hexBytes, netherNetCloseReason, readNetherNetFrame } from '../src/bedrock/nethernetFraming';
import { BedrockCodec, schemaForProtocol } from '../src/bedrock/codec';
import { BedrockFraming } from '../src/bedrock/frame';
import { describeIceServers, expandTurnUrls, parseTurnServers } from '../src/bedrock/nethernetMedia';
import { probeNetherNet } from '../src/bedrock/nethernetProbe';
import { encodeServicesSignal, parseServicesReceive } from '../src/bedrock/nethernetServices';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';

const OFFER = [
  'v=0',
  'o=- 1 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=fingerprint:sha-256 4A:AD:B9:B1:3F:82:18:3B:54:02:12:DF:3E:5D:49:6B:19:E5:7C:AB',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP4 0.0.0.0',
  'a=ice-ufrag:abc',
  '',
].join('\r\n');

function jwk(keys: ReturnType<typeof generateKeyPair>) {
  return {
    kty: 'EC',
    crv: 'P-384',
    x: base64UrlEncode(keys.publicKey.subarray(1, 49)),
    y: base64UrlEncode(keys.publicKey.subarray(49)),
  };
}

function serverAnswer(token?: string, digest = '4A:AD:B9:B1:3F:82:18:3B:54:02:12:DF:3E:5D:49:6B:19:E5:7C:AB'): string {
  const keys = generateKeyPair();
  const signed = token ?? signJwt({ cpk: jwk(keys) }, keys.privateKey, keys.publicKeyDer);
  const answer = OFFER.replace(
    'a=fingerprint:sha-256 4A:AD:B9:B1:3F:82:18:3B:54:02:12:DF:3E:5D:49:6B:19:E5:7C:AB',
    `a=fingerprint:sha-256 ${digest}`,
  );
  const attribute = attachIdentity(answer, { token: signed, privateKey: keys.privateKey, domain: 'self' });
  const line = attribute.split(/\r?\n/).find((entry) => entry.startsWith('a=identity:'))!;
  return answer.replace('m=', `${line}\r\nm=`);
}

describe('assertion NetherNet', () => {
  it('signe les empreintes DTLS du client et place a=identity avant m=', () => {
    const keys = generateKeyPair();
    const offer = attachIdentity(OFFER, { token: 'client-token', privateKey: keys.privateKey, domain: 'self' });

    const identityLine = offer.split(/\r?\n/).find((line) => line.startsWith('a=identity:'))!;
    expect(offer.indexOf(identityLine)).toBeLessThan(offer.indexOf('m='));

    const envelope = JSON.parse(new TextDecoder().decode(base64Decode(identityLine.slice('a=identity:'.length))));
    expect(envelope.idp).toEqual({ domain: 'self', protocol: 'default' });
    const assertion = JSON.parse(envelope.assertion);
    expect(assertion.token).toBe('client-token');
    const [header, empty, signature] = assertion.fingerprints.split('.');
    expect(empty).toBe('');
    const payload = base64UrlEncode(new TextEncoder().encode(fingerprintsPayload(extractFingerprints(OFFER))));
    const ok = p384.verify(
      base64UrlDecode(signature),
      new TextEncoder().encode(`${header}.${payload}`),
      keys.publicKey,
      { lowS: false },
    );
    expect(ok).toBe(true);
  });

  it('vérifie la réponse du serveur et retire a=identity', () => {
    const answer = serverAnswer();
    const verified = verifyServerIdentity(answer);
    expect(verified.sdp).not.toContain('a=identity:');
    expect(verified.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(verified.sdp).toContain('a=fingerprint:sha-256');
  });

  it('refuse une empreinte modifiée après signature', () => {
    const answer = serverAnswer();
    const tampered = answer.replace(/a=fingerprint:sha-256 [0-9A-F:]+/, 'a=fingerprint:sha-256 00:00:00:00');
    expect(() => verifyServerIdentity(tampered)).toThrow(/empreintes NetherNet/);
  });

  it('refuse un jeton expiré et une réponse sans identité', () => {
    const keys = generateKeyPair();
    const expired = signJwt({ cpk: jwk(keys) }, keys.privateKey, keys.publicKeyDer, { expiresInSeconds: -60 });
    expect(() => verifyServerIdentity(serverAnswer(expired))).toThrow(/expiré/);
    expect(() => verifyServerIdentity(OFFER)).toThrow(/identité unique/);
  });
});

describe('login NetherNet', () => {
  it('transporte le jeton multiplayer et déclare une identité authentifiée', () => {
    const keys = generateKeyPair();
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: '00000000-0000-4000-8000-000000000000', xuid: '42' },
      keys,
      protocolVersion: 800,
      version: '1.26.60',
      serverAddress: 'play.example.net:19132',
      chain: ['signed-chain'],
      multiplayerToken: 'multiplayer-token',
    });
    const identity = JSON.parse(packet.tokens.identity);
    expect(identity.AuthenticationType).toBe(0);
    expect(identity.Token).toBe('multiplayer-token');
    expect(JSON.parse(identity.Certificate).chain).toEqual(['signed-chain']);
  });

  it('reste hors ligne sans chaîne Mojang', () => {
    const keys = generateKeyPair();
    const packet = buildLoginPacket({
      profile: { name: 'Blade', uuid: '00000000-0000-4000-8000-000000000000' },
      keys,
      protocolVersion: 800,
      version: '1.26.60',
      serverAddress: 'localhost:19132',
    });
    const identity = JSON.parse(packet.tokens.identity);
    expect(identity.AuthenticationType).toBe(2);
    expect(identity.Token).toBe('');
  });
  it('journalise la cohérence chaîne/jeton sans secret', () => {
    const keys = generateKeyPair();
    const chainToken = signJwt(
      {
        extraData: { displayName: 'Blade', identity: '00000000-0000-4000-8000-000000000000', XUID: '42' },
        identityPublicKey: keys.publicKeyDer,
      },
      keys.privateKey,
      keys.publicKeyDer,
    );
    const multiplayerToken = signJwt({ cpk: jwk(keys) }, keys.privateKey, keys.publicKeyDer, {
      issuer: 'test',
    });
    const line = describeLoginForLog({
      profile: { name: 'Blade', uuid: '00000000-0000-4000-8000-000000000000', xuid: '42' },
      keys,
      protocolVersion: 2259,
      version: '1.26.70',
      serverAddress: 'https://123456:0:0',
      deviceOS: 2,
      chain: [chainToken],
      multiplayerToken,
    });
    expect(line).toContain('authType=0');
    expect(line).toContain('chaîne=notre-clé:oui');
    expect(line).toContain('xuid=profil:oui');
    expect(line).toContain('cpk=JWK(P-384) cpk=notre-clé:oui');
    expect(line).not.toContain(multiplayerToken);
    expect(line).not.toContain(keys.publicKeyDer);
  });

  it('signale un cpk qui ne porte pas notre clé', () => {
    const keys = generateKeyPair();
    const other = generateKeyPair();
    const multiplayerToken = signJwt({ cpk: jwk(other) }, other.privateKey, other.publicKeyDer);
    const line = describeLoginForLog({
      profile: { name: 'Blade', uuid: '00000000-0000-4000-8000-000000000000', xuid: '42' },
      keys,
      protocolVersion: 2259,
      version: '1.26.70',
      serverAddress: 'https://123456:0:0',
      chain: [],
      multiplayerToken,
    });
    expect(line).toContain('cpk=notre-clé:NON');
  });
});

describe('fragmentation NetherNet', () => {
  it('découpe puis réassemble un gros message dans l’ordre', () => {
    const payload = Uint8Array.from({ length: 25_000 }, (_, index) => index & 0xff);
    const fragments = fragmentMessage(payload);
    expect(fragments).toHaveLength(3);
    expect(Array.from(fragments, (fragment) => fragment[0])).toEqual([2, 1, 0]);
    const assembler = new NetherNetAssembler();
    expect(assembler.push(fragments[0])).toBeNull();
    expect(assembler.push(fragments[1])).toBeNull();
    expect(assembler.push(fragments[2])).toEqual(payload);
  });

  it('refuse des fragments dans le désordre et se réinitialise', () => {
    const fragments = fragmentMessage(Uint8Array.from({ length: 25_000 }, () => 1));
    const assembler = new NetherNetAssembler();
    assembler.push(fragments[0]);
    expect(() => assembler.push(fragments[2])).toThrow(/désordre/);
    expect(assembler.push(fragments[0])).toBeNull();
  });

  it('explique une fermeture avec l’état ICE, SCTP et du canal', () => {
    const reason = netherNetCloseReason('NetherNet : data channel fermé', {
      ice: 'failed',
      connection: 'failed',
      sctp: 'closed',
      channel: 'closed',
      detail: 'peer closed',
    });
    expect(reason).toContain('ice=failed');
    expect(reason).toContain('sctp=closed');
    expect(reason).toContain('canal=closed');
    expect(reason).toContain('peer closed');
  });
});

describe('trame 0xC1 sur ReliableDataChannel', () => {
  function handshakeMessage(): Uint8Array {
    const codec = new BedrockCodec(schemaForProtocol(2259));
    const framing = new BedrockFraming({ batchHeader: false, compressorInHeader: true });
    const batch = framing.encode(codec.encode('request_network_settings', { client_protocol: 2259 }));
    return fragmentMessage(batch)[0];
  }

  it('envoie 0x00 + longueur VarInt + 0xC1 sans 0xFE ni double préfixe', () => {
    const codec = new BedrockCodec(schemaForProtocol(2259));
    const framing = new BedrockFraming({ batchHeader: false, compressorInHeader: true });
    const batch = framing.encode(codec.encode('request_network_settings', { client_protocol: 2259 }));

    // Lot NetherNet : uniquement la longueur VarInt (6) puis le paquet.
    expect(Array.from(batch)).toEqual([0x06, 0xc1, 0x01, 0x00, 0x00, 0x08, 0xd3]);
    expect(Array.from(batch)).not.toContain(0xfe);

    const [message] = fragmentMessage(batch);
    // En-tête de fragmentation (0) puis le lot, rien d'autre.
    expect(Array.from(message)).toEqual([0x00, 0x06, 0xc1, 0x01, 0x00, 0x00, 0x08, 0xd3]);
    expect(hexBytes(message)).toBe('00 06 c1 01 00 00 08 d3');
  });

  it('relit le protocole 2259 exact dans la trame de handshake', () => {
    expect(readNetherNetFrame(handshakeMessage())).toEqual({
      fragmentHeader: 0,
      batchLength: 6,
      packetId: 0xc1,
      protocol: 2259,
    });
  });
});

describe('serveurs ICE du signaling NetherNet', () => {
  it('extrait TURN et STUN de la réponse JSON-RPC', () => {
    const servers = parseTurnServers({
      ExpirationInSeconds: 300,
      TurnAuthServers: [
        { Urls: ['turn:relay.example.net:3478'], Username: 'blade', Password: 'secret' },
        { Urls: ['stun:stun.example.net:3478'] },
      ],
    });

    expect(servers[0]).toEqual({
      urls: 'turn:relay.example.net:3478',
      username: 'blade',
      credential: 'secret',
    });
    expect(servers).toContainEqual({
      urls: 'turn:relay.example.net:3478?transport=tcp',
      username: 'blade',
      credential: 'secret',
    });
    expect(servers).toContainEqual({ urls: 'stun:stun.example.net:3478' });
    // Un STUN ne reçoit jamais les identifiants TURN.
    expect(servers.filter((server) => server.urls.startsWith('stun:'))).toEqual([
      { urls: 'stun:stun.example.net:3478' },
    ]);
  });

  it('accepte une réponse sérialisée, une enveloppe result et un URL unique', () => {
    const serialized = JSON.stringify({
      result: {
        TurnAuthServers: [
          { urls: 'turns:relay.example.net:5349?transport=tcp', username: 'u', credential: 'p' },
        ],
      },
    });
    expect(parseTurnServers(serialized)).toEqual([
      { urls: 'turns:relay.example.net:5349?transport=tcp', username: 'u', credential: 'p' },
    ]);
  });

  it('rassemble TurnAuthServers et StunServers séparés', () => {
    const servers = parseTurnServers({
      TurnAuthServers: [{ Urls: ['turn:relay.example.net:3478'], Username: 'u', Password: 'p' }],
      StunServers: [{ Urls: ['stun:stun.example.net:3478'] }],
    });
    expect(servers[0]).toEqual({
      urls: 'turn:relay.example.net:3478',
      username: 'u',
      credential: 'p',
    });
    expect(servers).toContainEqual({ urls: 'stun:stun.example.net:3478' });
  });

  it('lit les identifiants embarqués dans l’URL TURN', () => {
    const servers = parseTurnServers({ TurnAuthServers: [{ Urls: ['turn:user:p%40ss@relay.example.net:3478'] }] });
    expect(servers[0]).toEqual({
      urls: 'turn:relay.example.net:3478',
      username: 'user',
      credential: 'p%40ss',
    });
  });

  it('garde l’URL TURN sans transport en premier', () => {
    expect(expandTurnUrls('turn:relay.example.net:3478')).toEqual([
      'turn:relay.example.net:3478',
      'turn:relay.example.net:3478?transport=tcp',
      'turns:relay.example.net:5349?transport=tcp',
    ]);
  });

  it('garde l’URL TCP annoncée par le signaling en premier', () => {
    expect(expandTurnUrls('turn:relay.example.net:3478?transport=tcp')).toEqual([
      'turn:relay.example.net:3478?transport=tcp',
      'turns:relay.example.net:5349?transport=tcp',
    ]);
  });

  it('dédoublonne les variantes et ne fuit pas le secret dans le journal', () => {
    expect(expandTurnUrls('turn:relay.example.net:3478?transport=udp')).toEqual([
      'turn:relay.example.net:3478?transport=udp',
      'turn:relay.example.net:3478?transport=tcp',
      'turns:relay.example.net:5349?transport=tcp',
    ]);
    const summary = describeIceServers([
      { urls: 'turn:relay.example.net:3478', username: 'blade', credential: 'super-secret' },
    ]);
    expect(summary[0]).toContain('blade');
    expect(summary[0]).toContain('secret 12 o');
    expect(summary[0]).not.toContain('super-secret');
  });
});

describe('signaling services NetherNet', () => {
  it('emboîte le signal WebRTC dans le JSON-RPC Realms', () => {
    const raw = encodeServicesSignal(
      'jsonrpc',
      '111',
      '222',
      'CONNECTREQUEST',
      '333',
      'v=0',
      'request-id',
      'message-id',
    );
    const message = JSON.parse(raw);
    expect(message.method).toBe('Signaling_SendClientMessage_v1_0');
    expect(message.params.toPlayerId).toBe('222');
    expect(message.params.messageId).toBe('message-id');
    const inner = JSON.parse(message.params.message);
    expect(inner.method).toBe('Signaling_WebRtc_v1_0');
    expect(inner.params.netherNetId).toBe('111');
    expect(inner.params.message).toBe('CONNECTREQUEST 333 v=0');
  });

  it('encode le signaling Realms legacy avec son MessageId', () => {
    const raw = encodeServicesSignal(
      'legacy',
      '111',
      '222',
      'CONNECTREQUEST',
      '333',
      'v=0',
      'request-id',
      'message-id',
    );
    expect(JSON.parse(raw)).toEqual({
      Type: 1,
      To: '222',
      Message: 'CONNECTREQUEST 333 v=0',
      MessageId: 'message-id',
    });
  });

  it('relit un lot de signaux reçus', () => {
    const inner = JSON.stringify({
      jsonrpc: '2.0',
      method: 'Signaling_WebRtc_v1_0',
      params: { netherNetId: '222', message: 'CONNECTRESPONSE 333 v=0\r\na=group:BUNDLE 0' },
    });
    const message = {
      jsonrpc: '2.0',
      method: 'Signaling_ReceiveMessage_v1_0',
      params: [{ From: '222', Message: inner }],
    };
    expect(parseServicesReceive(message)).toEqual([
      {
        type: 'CONNECTRESPONSE',
        connectionId: '333',
        data: 'v=0\r\na=group:BUNDLE 0',
        networkId: '222',
      },
    ]);
  });
});

describe('détection NetherNet', () => {
  it('lit les métadonnées de GET /v1/join', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/v1/join') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ name: 'BDS', protocol: 2193, version: '1.26.60' }));
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      expect(await probeNetherNet('127.0.0.1', port)).toMatchObject({
        protocol: 2193,
        version: '1.26.60',
        secure: false,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('retourne null quand le serveur ne parle pas NetherNet', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      expect(await probeNetherNet('127.0.0.1', port)).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
