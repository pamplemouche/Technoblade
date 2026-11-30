#!/usr/bin/env python3
"""Faux serveur Minecraft (protocole 767 / 1.21.1) pour tester le bot sans Java.

Il accepte une connexion hors-ligne, envoie un monde plat avec un arbre, puis
répond aux paquets du client (minage, déplacements) et affiche ce qu'il reçoit.

    python3 tools/fake_minecraft_server.py --port 25599 --seconds 20

    # dans un autre terminal
    swift run technoblade --connect 127.0.0.1:25599 --seconds 10
"""

from __future__ import annotations

import argparse
import socket
import struct
import time
import zlib

PROTOCOL = 767

# Clientbound (1.21.1)
CB_KEEP_ALIVE = 0x26
CB_JOIN_GAME = 0x2B
CB_PLAYER_POSITION = 0x40
CB_SYSTEM_CHAT = 0x6C
CB_BLOCK_CHANGE = 0x09
CB_MAP_CHUNK = 0x27

# Serverbound (1.21.1)
SB_TELEPORT_CONFIRM = 0x00
SB_CHAT_MESSAGE = 0x06
SB_POSITION_LOOK = 0x1B
SB_BLOCK_DIG = 0x24
SB_ARM_ANIMATION = 0x36

LOG_STATE = 130   # oak_log (1.21.1)
STONE_STATE = 1
AIR_STATE = 0


# --------------------------------------------------------------------------
# Encodage
# --------------------------------------------------------------------------

def varint(value: int) -> bytes:
    out = bytearray()
    value &= 0xFFFFFFFF
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def read_varint(stream) -> int | None:
    result = 0
    shift = 0
    while True:
        raw = stream.recv(1)
        if not raw:
            return None
        byte = raw[0]
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result
        shift += 7
        if shift > 28:
            return None


def string(value: str) -> bytes:
    encoded = value.encode("utf-8")
    return varint(len(encoded)) + encoded


def position(x: int, y: int, z: int) -> bytes:
    packed = ((x & 0x3FFFFFF) << 38) | ((z & 0x3FFFFFF) << 12) | (y & 0xFFF)
    return struct.pack(">Q", packed)


def nbt_text(text: str) -> bytes:
    return b"\x0a" + b"\x08" + string("text") + string(text) + b"\x00"


# --------------------------------------------------------------------------
# Chunks palettisés
# --------------------------------------------------------------------------

def paletted(values: list[int], palette: list[int]) -> bytes:
    """Encode 4096 valeurs avec une palette indirecte de 4 bits."""
    assert len(palette) <= 16
    longs = []
    for start in range(0, 4096, 16):
        word = 0
        for slot in range(16):
            index = palette.index(values[start + slot])
            word |= (index & 0xF) << (slot * 4)
        longs.append(struct.pack(">Q", word))
    return b"\x04" + varint(len(palette)) + b"".join(varint(entry) for entry in palette) \
        + varint(256) + b"".join(longs)


def build_chunk(chunk_x: int, chunk_z: int) -> bytes:
    """Sol en pierre (y=63) et un tronc d'arbre en (1, 64..66, 1)."""
    sections = []
    for section_index in range(24):
        block_count = 0
        values = [AIR_STATE] * 4096
        if section_index == 7:            # y 48..63
            for z in range(16):
                for x in range(16):
                    values[(15 * 16 + z) * 16 + x] = STONE_STATE
            block_count = 256
        elif section_index == 8:          # y 64..79
            for y_local in range(3):      # y 64, 65, 66
                values[(y_local * 16 + 1) * 16 + 1] = LOG_STATE
            block_count = 3
        palette = [AIR_STATE, STONE_STATE, LOG_STATE]
        sections.append(struct.pack(">h", block_count) + paletted(values, palette)
                        + b"\x00" + varint(0))   # biomes : valeur unique 0

    data = b"".join(sections)
    heightmaps = b"\x0a" + string("") + b"\x00"   # compound vide
    return struct.pack(">i", chunk_x) + struct.pack(">i", chunk_z) + heightmaps \
        + varint(len(data)) + data


# --------------------------------------------------------------------------
# Serveur
# --------------------------------------------------------------------------

class Session:
    def __init__(self, connection: socket.socket):
        self.connection = connection
        self.compression = -1
        self.chunks_sent = 0
        self.dig_count = 0
        self.chat_lines: list[str] = []
        self.blocks = {}
        self.closed = False

    def read_packet(self):
        length = read_varint(self.connection)
        if length is None:
            return None
        body = self._read_exact(length)
        if body is None:
            return None
        if self.compression >= 0:
            inner = Reader(body)
            uncompressed = inner.varint()
            rest = body[inner.offset:]
            body = rest if uncompressed == 0 else zlib.decompress(rest)
        reader = Reader(body)
        packet_id = reader.varint()
        return packet_id, body[reader.offset:]

    def send(self, packet_id: int, payload: bytes = b"") -> None:
        body = varint(packet_id) + payload
        if self.compression >= 0:
            if len(body) >= self.compression:
                body = varint(len(body)) + zlib.compress(body)
            else:
                body = varint(0) + body
        try:
            self.connection.sendall(varint(len(body)) + body)
        except (BrokenPipeError, ConnectionResetError):
            # Le client s'est déconnecté (fin de session) : ce n'est pas une
            # erreur du serveur, et la CI ne doit pas échouer pour autant.
            self.closed = True

    def _read_exact(self, count: int) -> bytes | None:
        buffer = b""
        while len(buffer) < count:
            chunk = self.connection.recv(count - len(buffer))
            if not chunk:
                return None
            buffer += chunk
        return buffer


class Reader:
    def __init__(self, data: bytes):
        self.data = data
        self.offset = 0

    def varint(self) -> int:
        result = 0
        shift = 0
        while True:
            byte = self.data[self.offset]
            self.offset += 1
            result |= (byte & 0x7F) << shift
            if not byte & 0x80:
                return result
            shift += 7

    def unpack(self, fmt: str):
        size = struct.calcsize(fmt)
        value = struct.unpack_from(fmt, self.data, self.offset)[0]
        self.offset += size
        return value

    def read_position(self) -> tuple[int, int, int]:
        raw = self.unpack(">Q")

        def sign(value: int, bits: int) -> int:
            return value - (1 << bits) if value & (1 << (bits - 1)) else value

        x = sign((raw >> 38) & 0x3FFFFFF, 26)
        z = sign((raw >> 12) & 0x3FFFFFF, 26)
        y = sign(raw & 0xFFF, 12)
        return x, y, z


def serve(port: int, seconds: float) -> None:
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", port))
    listener.listen(1)
    listener.settimeout(seconds + 5)
    print(f"Faux serveur Minecraft 1.21.1 sur 127.0.0.1:{port}")

    try:
        connection, address = listener.accept()
    except socket.timeout:
        print("Aucun client.")
        return
    print(f"Client connecté depuis {address[0]}:{address[1]}")
    connection.settimeout(seconds + 5)
    session = Session(connection)

    handshake = session.read_packet()
    if handshake is None:
        return
    login_start = session.read_packet()
    if login_start is None:
        return
    reader = Reader(login_start[1])
    name_length = reader.varint()
    name = login_start[1][reader.offset:reader.offset + name_length].decode("utf-8", "ignore")
    print(f"Login de {name} (protocole {PROTOCOL})")

    session.send(0x03, varint(64))   # non compressé
    session.compression = 64         # à partir d'ici tout est compressé
    session.send(0x02, b"\x00" * 16 + string(name) + varint(0))

    for _ in range(3):          # accusé de login, réglages, known packs
        if session.read_packet() is None:
            return
    session.send(0x03)          # fin de configuration
    if session.read_packet() is None:
        return

    # Entrée en jeu
    join = struct.pack(">i", 42) + b"\x00" + varint(1) + string("minecraft:overworld")
    join += varint(20) + varint(10) + varint(10) + b"\x00\x01\x00"
    join += varint(0) + string("minecraft:overworld") + struct.pack(">q", 0)
    join += b"\x00" + b"\xff" + b"\x00\x01\x00" + varint(0) + varint(63) + b"\x00"
    session.send(CB_JOIN_GAME, join)

    session.send(CB_MAP_CHUNK, build_chunk(0, 0))
    session.chunks_sent += 1
    session.send(CB_MAP_CHUNK, build_chunk(-1, 0))
    session.chunks_sent += 1

    session.send(CB_PLAYER_POSITION,
                 struct.pack(">ddd", 8.5, 64.0, 8.5) + struct.pack(">ff", 0.0, 0.0) + b"\x00" + varint(7))
    session.send(CB_SYSTEM_CHAT, nbt_text("Bienvenue sur le serveur de test.") + b"\x00")

    deadline = time.time() + seconds
    last_keep_alive = time.time()
    while time.time() < deadline:
        if time.time() - last_keep_alive > 5:
            session.send(CB_KEEP_ALIVE, struct.pack(">q", int(time.time())))
            last_keep_alive = time.time()
        if session.closed:
            break
        try:
            packet = session.read_packet()
        except socket.timeout:
            break
        except (BrokenPipeError, ConnectionResetError):
            break
        if packet is None:
            break
        packet_id, payload = packet
        reader = Reader(payload)
        if packet_id == SB_BLOCK_DIG:
            status = reader.varint()
            x, y, z = reader.read_position()
            if status == 2:
                session.dig_count += 1
                session.blocks[(x, y, z)] = AIR_STATE
                session.send(CB_BLOCK_CHANGE, position(x, y, z) + varint(AIR_STATE))
                if session.dig_count <= 12:
                    print(f"  minage terminé en ({x}, {y}, {z})")
        elif packet_id == SB_CHAT_MESSAGE:
            length = reader.varint()
            text = payload[reader.offset:reader.offset + length].decode("utf-8", "ignore")
            session.chat_lines.append(text)
            print(f"  chat : {text}")
        elif packet_id == SB_POSITION_LOOK:
            pass
        elif packet_id == SB_ARM_ANIMATION:
            pass

    print("")
    print("— Bilan —")
    print(f"chunks envoyés      : {session.chunks_sent}")
    print(f"blocs minés         : {session.dig_count}")
    print(f"messages de chat    : {len(session.chat_lines)}")
    for line in session.chat_lines[:10]:
        print(f"  « {line} »")
    connection.close()
    listener.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Faux serveur Minecraft 1.21.1")
    parser.add_argument("--port", type=int, default=25599)
    parser.add_argument("--seconds", type=float, default=20)
    arguments = parser.parse_args()
    serve(arguments.port, arguments.seconds)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
