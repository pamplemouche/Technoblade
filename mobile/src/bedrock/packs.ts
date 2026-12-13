/**
 * Téléchargement réel des packs du serveur : assemblage des chunks,
 * vérification SHA-256, décompression et lecture du manifeste. Le client
 * se présente comme un vrai client Bedrock, donc il doit posséder et
 * utiliser les packs (addons type management tools compris), pas faire
 * semblant de les avoir.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { inflateRaw } from 'pako';
import { unsafe } from '@noble/ciphers/aes.js';

export interface DownloadedPack {
  id: string;
  bytes: Uint8Array;
  sha256Hex: string;
  hashVerified: boolean;
  manifest?: Record<string, any>;
  files: string[];
  /** Définitions lues dans le pack : items, blocs, entités. */
  definitions: { items: string[]; blocks: string[]; entities: string[] };
  texts: Record<string, string>;
}

const memoryCache = new Map<string, DownloadedPack>();

export function cachedPack(id: string): DownloadedPack | undefined {
  return memoryCache.get(id);
}

function aes256Cfb8Decrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const register = Uint8Array.from(key.subarray(0, 16));
  const expanded = unsafe.expandKeyLE(key);
  const output = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index += 1) {
    const keystream = unsafe.encryptBlock(expanded, Uint8Array.from(register))[0];
    output[index] = data[index] ^ keystream;
    register.copyWithin(0, 1);
    register[15] = data[index];
  }
  return output;
}

function latin1Bytes(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
}

/** Déchiffre un pack à content_key via son index contents.json. */
function decryptPackFiles(
  unzipped: Record<string, Uint8Array>,
  contentKey: string,
): Record<string, Uint8Array> {
  const key = latin1Bytes(contentKey);
  if (key.length !== 32) return unzipped;
  const index = unzipped['contents.json'];
  if (!index || index.length < 256) return unzipped;
  const body = aes256Cfb8Decrypt(key, index.subarray(256));
  const parsed = JSON.parse(new TextDecoder('iso-8859-1').decode(body));
  const output = { ...unzipped };
  for (const entry of parsed.content ?? []) {
    if (entry.key && output[entry.path]) {
      output[entry.path] = aes256Cfb8Decrypt(latin1Bytes(entry.key), output[entry.path]);
    }
  }
  return output;
}

export function assemblePack(
  id: string,
  chunks: Map<number, Uint8Array>,
  expectedSize: number,
  expectedHash?: Uint8Array,
  contentKey?: string,
): DownloadedPack {
  const ordered = [...chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes);
  const total = ordered.reduce((sum, bytes) => sum + bytes.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of ordered) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (expectedSize > 0 && total !== expectedSize) {
    throw new Error(
      `pack ${id} incomplet : ${total} octets reçus, ${expectedSize} annoncés. Reconnectez-vous pour retélécharger.`,
    );
  }
  const digest = sha256(bytes);
  const sha256Hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const hashVerified =
    !!expectedHash &&
    expectedHash.length === digest.length &&
    expectedHash.every((byte, index) => byte === digest[index]);

  let manifest: Record<string, any> | undefined;
  let files: string[] = [];
  const definitions = { items: [] as string[], blocks: [] as string[], entities: [] as string[] };
  const texts: Record<string, string> = {};
  try {
    const unzipped = contentKey ? decryptPackFiles(unzip(bytes), contentKey) : unzip(bytes);
    files = Object.keys(unzipped);
    const decoder = new TextDecoder();
    for (const [path, content] of Object.entries(unzipped)) {
      if (path.endsWith('manifest.json') && !manifest) {
        try { manifest = JSON.parse(decoder.decode(content)); } catch { /* manifeste illisible */ }
      }
      const identifier = (json: any) =>
        json?.['minecraft:item']?.description?.identifier ??
        json?.['minecraft:block']?.description?.identifier ??
        json?.['minecraft:entity']?.description?.identifier ??
        json?.['minecraft:client_entity']?.description?.identifier;
      if (path.endsWith('.json') && /(^|\/)(items|blocks|entities|entity|attachables)\//.test(path)) {
        try {
          const name = identifier(JSON.parse(decoder.decode(content)));
          if (name) {
            if (path.includes('/items/') || path.startsWith('items/')) definitions.items.push(name);
            else if (path.includes('/blocks/') || path.startsWith('blocks/')) definitions.blocks.push(name);
            else definitions.entities.push(name);
          }
        } catch { /* définition illisible, ignorée */ }
      }
      if (path.startsWith('texts/') && path.endsWith('.lang')) {
        texts[path] = decoder.decode(content);
      }
    }
  } catch {
    // Pack chiffré (content_key) ou non-zip : on garde les octets bruts,
    // le serveur a quand même reçu un vrai téléchargement complet.
  }
  const pack: DownloadedPack = { id, bytes, sha256Hex, hashVerified, manifest, files, definitions, texts };
  memoryCache.set(id, pack);
  void persistPack(pack);
  return pack;
}

/** Persiste le pack sur l'appareil quand le système de fichiers est là. */
async function persistPack(pack: DownloadedPack): Promise<void> {
  try {
    const FileSystem = await import('expo-file-system/legacy');
    const directory = `${FileSystem.documentDirectory}packs/${pack.id.replace(/[^\w.-]/g, '_')}/`;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    let binary = '';
    for (let index = 0; index < pack.bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...pack.bytes.subarray(index, index + 0x8000));
    }
    await FileSystem.writeAsStringAsync(`${directory}pack.zip`, btoa(binary), {
      encoding: FileSystem.EncodingType.Base64,
    });
    await FileSystem.writeAsStringAsync(
      `${directory}meta.json`,
      JSON.stringify({
        id: pack.id,
        sha256: pack.sha256Hex,
        hashVerified: pack.hashVerified,
        manifest: pack.manifest ?? null,
        files: pack.files,
        definitions: pack.definitions,
      }),
    );
  } catch {
    // Environnement sans fichiers (tests, web) : le cache mémoire suffit.
  }
}

/** Lecteur zip minimal (pako déjà embarqué) : entrées stockées ou déflatées. */
export function unzip(bytes: Uint8Array): Record<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const out: Record<string, Uint8Array> = {};
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    if (!name.endsWith('/')) {
      out[name] = method === 8 ? inflateRaw(data) : Uint8Array.from(data);
    }
    offset = dataStart + compressedSize;
  }
  if (Object.keys(out).length === 0) throw new Error('archive zip illisible');
  return out;
}
