/**
 * Login Java `online-mode=true` de bout en bout contre un faux serveur qui
 * joue le vrai flux : Encryption Request, RSA, AES-128 CFB8, compression,
 * configuration, position V2. Plus les briques crypto et l'auth Java mockée.
 */

import { createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, constants } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MicrosoftAuth, type Account } from "../src/auth/microsoft";
import { Reader, Writer } from "../src/mc/buffer";
import { JavaClient } from "../src/mc/client";
import { aesCfb8DecryptStream, aesCfb8Stream, rsaEncrypt, serverHash, signedHex } from "../src/mc/crypto";
import { FrameReader, decodeFrameBody, encodeFrame } from "../src/mc/framing";
import { LATEST_PROFILE, PROFILES, V1_21_11, profileForVersion } from "../src/mc/protocol";
import { openNodeTransport } from "./helpers/nodeTransport";

describe("profils Java récents", () => {
  it("couvre 765 à 777, dernier par défaut", () => {
    expect(PROFILES.map((p) => p.protocolVersion)).toEqual([
      777, 776, 775, 774, 773, 772, 771, 770, 769, 768, 767, 766, 765
    ]);
    expect(LATEST_PROFILE.minecraftVersion).toBe("26.3");
    expect(profileForVersion("26.1.2").protocolVersion).toBe(775);
    expect(profileForVersion("1.21.10").protocolVersion).toBe(773);
    expect(profileForVersion("inconnue").protocolVersion).toBe(777);
  });
});

describe("crypto du login online", () => {
  it("AES-128 CFB8 en flux, fragmenté, identique à OpenSSL", () => {
    const key = Uint8Array.from({ length: 16 }, (_, i) => i);
    const plain = new TextEncoder().encode("Technoblade ne meurt jamais, même en CFB8.");
    const cipher = createCipheriv("aes-128-cfb8", key, key);
    const expected = Buffer.concat([cipher.update(plain), cipher.final()]);

    const encrypt = aesCfb8Stream(key, key);
    const parts = [encrypt(plain.subarray(0, 3)), encrypt(plain.subarray(3, 20)), encrypt(plain.subarray(20))];
    const got = Buffer.concat(parts.map((p) => Buffer.from(p)));
    expect(got.equals(expected)).toBe(true);

    const decrypt = aesCfb8DecryptStream(key, key);
    const back = Buffer.concat([decrypt(got.subarray(0, 7)), decrypt(got.subarray(7))].map((p) => Buffer.from(p)));
    expect(back.toString()).toBe("Technoblade ne meurt jamais, même en CFB8.");
  });

  it("empreinte de session au format hexadécimal signé Java", () => {
    expect(signedHex(Uint8Array.from([0x00, 0xab, 0xcd]))).toBe("abcd");
    expect(signedHex(new Uint8Array(20).fill(0xff))).toBe("-1");
    const hash = serverHash("", new Uint8Array(16).fill(7), new Uint8Array([1, 2, 3]));
    expect(hash).toMatch(/^-?[0-9a-f]+$/);
  });

  it("RSA PKCS#1 v1.5 déchiffré par la clé privée du serveur", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const der = publicKey.export({ type: "spki", format: "der" });
    const secret = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);
    const encrypted = rsaEncrypt(new Uint8Array(der), secret);
    const decrypted = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(encrypted)
    );
    expect([...decrypted]).toEqual([...secret]);
  });
});

describe("auth Java (Microsoft → Minecraft Services)", () => {
  const account: Account = {
    gamertag: "Noam",
    xuid: "1",
    userHash: "uhs",
    xstsToken: "xsts-realms",
    xblToken: "xbl",
    obtainedAt: Date.now()
  };

  it("enchaîne XSTS Java, login_with_xbox, profil, puis join de session", async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body });
      const json = (value: unknown, status = 200) => ({
        ok: status < 300,
        status,
        text: async () => JSON.stringify(value)
      });
      if (url.includes("xsts")) {
        return json({ Token: "xsts-java", DisplayClaims: { xui: [{ uhs: "uhs" }] } });
      }
      if (url.endsWith("/authentication/login_with_xbox")) {
        expect(JSON.parse(init!.body!).identityToken).toBe("XBL3.0 x=uhs;xsts-java");
        return json({ access_token: "mc-token", expires_in: 86400 });
      }
      if (url.endsWith("/minecraft/profile")) return json({ id: "0123456789abcdef0123456789abcdef", name: "NoamOfficiel" });
      if (url.endsWith("/entitlements/mcstore")) return json({ items: [{ name: "game_minecraft" }] });
      if (url.endsWith("/session/minecraft/join")) {
        const body = JSON.parse(init!.body!);
        expect(body).toEqual({
          accessToken: "mc-token",
          selectedProfile: "0123456789abcdef0123456789abcdef",
          serverId: "-abc123"
        });
        return { ok: true, status: 204, text: async () => "" };
      }
      throw new Error(`appel inattendu ${url}`);
    };
    const auth = new MicrosoftAuth({ fetchImpl: fetchImpl as never });
    const profile = await auth.javaProfile(account);
    expect(profile.name).toBe("NoamOfficiel");
    await auth.joinJavaSession(profile, "-abc123");
    expect(calls.some((c) => c.url.includes("api.minecraftservices.com"))).toBe(true);
    expect(calls.some((c) => c.url.includes("sessionserver.mojang.com"))).toBe(true);
  });

  it("dit clairement quand le compte n'a pas Java Edition", async () => {
    const fetchImpl = async (url: string) => {
      const json = (value: unknown, status = 200) => ({
        ok: status < 300,
        status,
        text: async () => JSON.stringify(value)
      });
      if (url.includes("xsts")) return json({ Token: "t", DisplayClaims: { xui: [{ uhs: "uhs" }] } });
      if (url.endsWith("/authentication/login_with_xbox")) return json({ access_token: "mc" });
      if (url.endsWith("/minecraft/profile")) return json({ error: "NOT_FOUND" }, 404);
      throw new Error(`appel inattendu ${url}`);
    };
    const auth = new MicrosoftAuth({ fetchImpl: fetchImpl as never });
    await expect(auth.javaProfile(account)).rejects.toThrow(/pas de profil Java Edition/);
  });
});

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

describe("connexion online-mode=true (1.21.11 / 774)", () => {
  it("chiffre, s'authentifie auprès de Mojang et entre en jeu", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const publicDer = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
    const verifyToken = Uint8Array.from([9, 8, 7, 6]);
    const seen: string[] = [];
    let joinedHash: string | null = null;

    server = createServer((socket: Socket) => {
      const reader = new FrameReader();
      let decrypt: ((data: Buffer) => Buffer) | null = null;
      let encrypt: ((data: Buffer) => Buffer) | null = null;
      let compression = -1;
      let stage = 0;

      const send = (id: number, body: Writer) => {
        const frame = Buffer.from(encodeFrame(id, body.bytes(), compression));
        socket.write(encrypt ? encrypt(frame) : frame);
      };

      socket.on("data", (chunk: Buffer) => {
        const plain = decrypt ? decrypt(chunk) : chunk;
        for (const body of reader.push(new Uint8Array(plain))) {
          const frame = decodeFrameBody(body, compression >= 0);
          const r = new Reader(frame.payload);
          stage += 1;
          if (stage === 1) {
            expect(frame.id).toBe(0); // handshake
            expect(r.varInt()).toBe(774);
            seen.push("handshake");
          } else if (stage === 2) {
            expect(frame.id).toBe(0); // login start
            expect(r.string()).toBe("NoamOfficiel");
            seen.push("login-start");
            const request = new Writer().string("");
            request.varInt(publicDer.length).raw(publicDer);
            request.varInt(verifyToken.length).raw(verifyToken);
            request.boolean(true);
            send(0x01, request); // encryption request
          } else if (stage === 3) {
            expect(frame.id).toBe(0x01); // encryption response, encore en clair
            const readArray = () => {
              const length = r.varInt();
              const bytes = r.bytes.slice(r.offset, r.offset + length);
              r.offset += length;
              return Buffer.from(bytes);
            };
            const secret = privateDecrypt(
              { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
              readArray()
            );
            const token = privateDecrypt(
              { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
              readArray()
            );
            expect([...token]).toEqual([...verifyToken]);
            expect(joinedHash).toBe(serverHash("", new Uint8Array(secret), publicDer));
            seen.push("encryption");
            const cipher = createCipheriv("aes-128-cfb8", secret, secret);
            const decipher = createDecipheriv("aes-128-cfb8", secret, secret);
            encrypt = (data) => cipher.update(data);
            decrypt = (data) => decipher.update(data);
            send(0x03, new Writer().varInt(256)); // set compression, chiffré
            compression = 256;
            const success = new Writer()
              .raw(Uint8Array.from({ length: 16 }, (_, i) => i))
              .string("NoamOfficiel")
              .varInt(0);
            send(0x02, success); // login success
          } else if (stage === 4) {
            expect(frame.id).toBe(0x03); // login acknowledged
            seen.push("login-ack");
          } else if (stage === 5 || stage === 6) {
            seen.push(stage === 5 ? "client-settings" : "brand");
            if (stage === 6) {
              // known packs : le client doit répondre une liste vide honnête
              const packs = new Writer().varInt(1).string("minecraft").string("core").string("1.21.11");
              send(V1_21_11.configuration.selectKnownPacksClientbound, packs);
            }
          } else if (stage === 7) {
            expect(frame.id).toBe(V1_21_11.configuration.selectKnownPacksServerbound);
            expect(r.varInt()).toBe(0);
            seen.push("known-packs-vide");
            send(V1_21_11.configuration.finishClientbound, new Writer());
          } else if (stage === 8) {
            expect(frame.id).toBe(V1_21_11.configuration.finishServerbound);
            send(V1_21_11.play.joinGame, new Writer().int(42));
          } else if (stage === 9 || stage === 10) {
            seen.push(stage === 9 ? "play-settings" : "player-loaded");
            if (stage === 10) {
              const sync = new Writer()
                .varInt(7)
                .double(10).double(64).double(-3)
                .double(0).double(0).double(0)
                .float(90).float(0)
                .int(0);
              send(V1_21_11.play.playerPosition, sync);
            }
          } else if (stage === 11) {
            expect(frame.id).toBe(V1_21_11.play.teleportConfirm);
            expect(r.varInt()).toBe(7);
            seen.push("teleport-confirm");
          } else if (stage === 12) {
            expect(frame.id).toBe(V1_21_11.play.chatMessage);
            expect(r.string()).toBe("gg");
            seen.push("chat");
          }
        }
      });
    });

    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    const client = new JavaClient({
      host: "127.0.0.1",
      port,
      username: "PseudoLibreIgnore",
      profile: V1_21_11,
      auth: {
        username: "NoamOfficiel",
        uuid: "01234567-89ab-cdef-0123-456789abcdef",
        joinSession: async (hash) => {
          joinedHash = hash;
        }
      }
    });
    await client.connect(await openNodeTransport("127.0.0.1", port));
    expect(client.isJoined).toBe(true);
    await new Promise((done) => setTimeout(done, 200));
    expect(client.playerPosition).toEqual({ x: 10, y: 64, z: -3 });
    client.chat("gg");
    await new Promise((done) => setTimeout(done, 300));
    client.disconnect();
    expect(seen).toEqual([
      "handshake", "login-start", "encryption", "login-ack", "client-settings", "brand",
      "known-packs-vide", "play-settings", "player-loaded", "teleport-confirm", "chat"
    ]);
  });

  it("refuse un serveur online sans compte, avec un message clair", async () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const publicDer = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
    server = createServer((socket: Socket) => {
      const reader = new FrameReader();
      let count = 0;
      socket.on("data", (chunk: Buffer) => {
        for (const _body of reader.push(new Uint8Array(chunk))) {
          count += 1;
          if (count === 2) {
            const request = new Writer().string("");
            request.varInt(publicDer.length).raw(publicDer);
            request.varInt(4).raw(Uint8Array.from([1, 2, 3, 4]));
            request.boolean(true);
            socket.write(Buffer.from(encodeFrame(0x01, request.bytes(), -1)));
          }
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const client = new JavaClient({ host: "127.0.0.1", port, username: "Techno", profile: V1_21_11 });
    await expect(client.connect(await openNodeTransport("127.0.0.1", port))).rejects.toThrow(
      /online-mode=true/
    );
  });
});
