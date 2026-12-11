import { describe, expect, it } from "vitest";
import { Reader, Writer } from "../src/mc/buffer";
import { FrameReader, decodeFrameBody, encodeFrame } from "../src/mc/framing";
import { plainText, readAnonymousNbt } from "../src/mc/nbt";
import { V1_21_1, profileForVersion } from "../src/mc/protocol";
import { md5, offlineUuid, packPosition, readVarInt, unpackPosition, uuidToString, writeVarInt } from "../src/mc/varint";

describe("encodage du protocole", () => {
  it("encode et relit les VarInt", () => {
    for (const value of [0, 1, 127, 128, 255, 300, 767, 2_147_483_647]) {
      const encoded = writeVarInt(value);
      const decoded = readVarInt(encoded, 0);
      expect(decoded.value).toBe(value);
      expect(decoded.offset).toBe(encoded.length);
    }
    expect([...writeVarInt(300)]).toEqual([0xac, 0x02]);
  });

  it("compacte une position sur 64 bits, y compris négative", () => {
    for (const position of [{ x: 0, y: 64, z: 0 }, { x: -15, y: -60, z: 128 }, { x: 33_554_431, y: 255, z: -1 }]) {
      expect(unpackPosition(packPosition(position.x, position.y, position.z))).toEqual(position);
    }
  });

  it("calcule l'UUID hors-ligne comme Java", () => {
    expect(uuidToString(offlineUuid("Notch"))).toBe("b50ad385-829d-3141-a216-7e7d7539ba7f");
    expect(Buffer.from(md5(new TextEncoder().encode("abc"))).toString("hex")).toBe(
      "900150983cd24fb0d6963f7d28e17f72"
    );
  });

  it("écrit et relit chaînes, entiers et flottants", () => {
    const writer = new Writer().string("ferme à fer").int(-42).long(1n << 40n).float(1.5).double(-2.25).boolean(true);
    const reader = new Reader(writer.bytes());
    expect(reader.string()).toBe("ferme à fer");
    expect(reader.int()).toBe(-42);
    expect(reader.long()).toBe(1n << 40n);
    expect(reader.float()).toBe(1.5);
    expect(reader.double()).toBe(-2.25);
    expect(reader.boolean()).toBe(true);
  });
});

describe("encadrement des paquets", () => {
  it("encode sans compression", () => {
    const frame = encodeFrame(0x26, new Uint8Array([1, 2, 3]), -1);
    const [body] = new FrameReader().push(frame);
    const decoded = decodeFrameBody(body, false);
    expect(decoded.id).toBe(0x26);
    expect([...decoded.payload]).toEqual([1, 2, 3]);
  });

  it("compresse au-delà du seuil et laisse les petits paquets bruts", () => {
    const reader = new FrameReader();
    const [first] = reader.push(encodeFrame(0x01, new Uint8Array([7]), -1));
    expect(decodeFrameBody(first, false).id).toBe(0x01);
    // Le mode de compression est choisi au décodage, pas à la réception.
    const [big] = reader.push(encodeFrame(0x02, new Uint8Array(200).fill(9), 64));
    const decoded = decodeFrameBody(big, true);
    expect(decoded.id).toBe(0x02);
    expect(decoded.payload.length).toBe(200);
  });

  it("recolle un flux livré octet par octet", () => {
    const reader = new FrameReader();
    const stream = encodeFrame(0x00, new Uint8Array([5, 6, 7, 8]), -1);
    const collected: Uint8Array[] = [];
    for (const byte of stream) collected.push(...reader.push(new Uint8Array([byte])));
    expect(collected.length).toBe(1);
    expect([...decodeFrameBody(collected[0], false).payload]).toEqual([5, 6, 7, 8]);
  });
});

describe("composants de chat", () => {
  it("extrait le texte d'un composant NBT (racine sans nom, chaînes en 2 octets)", () => {
    // { text: "Bonjour", extra: [ { text: ", chat" } ] }
    const bytes = new Uint8Array([
      0x0a, // compound (racine sans nom)
      0x08, 0x00, 0x04, 0x74, 0x65, 0x78, 0x74, 0x00, 0x07, 0x42, 0x6f, 0x6e, 0x6a, 0x6f, 0x75, 0x72,
      0x09, 0x00, 0x05, 0x65, 0x78, 0x74, 0x72, 0x61, 0x0a, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x00, 0x04, 0x74, 0x65, 0x78, 0x74, 0x00, 0x06, 0x2c, 0x20, 0x63, 0x68, 0x61, 0x74,
      0x00, // fin du compound enfant
      0x00 // fin du compound racine
    ]);
    const tag = readAnonymousNbt({ bytes, offset: 0 });
    expect(plainText(tag.value)).toBe("Bonjour, chat");
  });
});

describe("profils de version", () => {
  it("retombe sur la dernière version par défaut", () => {
    expect(profileForVersion("1.21.1")).toBe(V1_21_1);
    expect(profileForVersion("0.0").protocolVersion).toBe(777);
    expect(V1_21_1.play.blockDig).toBe(0x24);
  });
});
