/**
 * Serveurs ICE du signaling NetherNet.
 *
 * `Signaling_TurnAuth_v1_0` (JSON-RPC) et le message `Type=2` du signaling
 * legacy poussent la même structure :
 * `{ TurnAuthServers: [{ Urls: [...], Username, Password }] }`.
 * Les URLs `stun:` n'ont pas d'identifiants ; les URLs `turn:` en ont.
 * Sans ces relais, un téléphone en 4G n'a que ses candidats hôte et ICE finit
 * en `failed` dès que l'opérateur bloque l'UDP direct.
 */

export interface IceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? (value as UnknownRecord) : null;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function decode(result: unknown): unknown {
  if (typeof result !== 'string') return result;
  try {
    return JSON.parse(result);
  } catch {
    return null;
  }
}

const SERVER_KEYS = [
  'TurnAuthServers',
  'turnAuthServers',
  'IceServers',
  'iceServers',
  'StunServers',
  'stunServers',
  'Servers',
  'servers',
];

/** Déballe les enveloppes possibles d'une réponse de signaling. */
function serverList(result: unknown): unknown[] {
  const data = decode(result);
  if (Array.isArray(data)) return data;
  const record = asRecord(data);
  if (!record) return [];

  const entries: unknown[] = [];
  const collect = (container: UnknownRecord) => {
    for (const key of SERVER_KEYS) {
      const value = container[key];
      if (Array.isArray(value)) entries.push(...value);
      else if (value !== undefined && value !== null) entries.push(value);
    }
  };

  // Une entrée de serveur passée directement (pas d'enveloppe).
  if (record.Urls !== undefined || record.urls !== undefined || record.Url !== undefined || record.url !== undefined) {
    return [record];
  }

  collect(record);
  for (const nested of [record.result, record.data, record.credentials, record.Credentials]) {
    if (Array.isArray(nested)) entries.push(...nested);
    else {
      const nestedRecord = asRecord(nested);
      if (nestedRecord) collect(nestedRecord);
    }
  }
  return entries;
}

/**
 * Sépare `turn:user:password@host:port` en URL et identifiants. Le mot de passe
 * peut contenir `:` ; on coupe donc au dernier `@` puis au premier `:`.
 */
function splitCredentials(rawUrl: string): { url: string; username?: string; credential?: string } {
  const match = rawUrl.match(/^(turns?|stuns?):\/{0,2}([^@/]+)@(.+)$/i);
  if (!match) return { url: rawUrl };
  const [, scheme, userinfo, host] = match;
  const separator = userinfo.indexOf(':');
  if (separator < 0) return { url: `${scheme}:${host}`, username: userinfo };
  return {
    url: `${scheme}:${host}`,
    username: userinfo.slice(0, separator),
    credential: userinfo.slice(separator + 1),
  };
}

/**
 * Ajoute les variantes que le client Bedrock essaie sur un relais TURN :
 * l'URL d'origine, TCP, puis TLS sur 5349. Les URLs `stun:` restent uniques.
 */
export function expandTurnUrls(rawUrl: string): string[] {
  const url = rawUrl.trim();
  if (!url) return [];
  if (!/^turns?:(?:\/\/)?/i.test(url)) return [url];

  const normalized = url.replace(/^turn:\/\/?/i, 'turn:').replace(/^turns:\/\/?/i, 'turns:');
  const variants: string[] = [normalized];
  const push = (value: string) => {
    if (!variants.includes(value)) variants.push(value);
  };

  const hasTransport = /[?&]transport=/i.test(normalized);
  const withTransport = (transport: string) =>
    hasTransport
      ? normalized.replace(/([?&]transport=)[^&]*/i, `$1${transport}`)
      : `${normalized}${normalized.includes('?') ? '&' : '?'}transport=${transport}`;

  // L'URL annoncée par le signaling reste la première : le relais peut être
  // TCP-only et une variante UDP inventée ferait échouer la collecte.
  if (/^turns:/i.test(normalized)) {
    push(withTransport('tcp'));
  } else {
    push(withTransport('tcp'));
    const host = normalized.replace(/^turn:(?:\/\/)?/i, '').split(/[:?]/)[0];
    if (host) push(`turns:${host}:5349?transport=tcp`);
  }
  return variants;
}

function isStunUrl(url: string): boolean {
  return /^stuns?:/i.test(url);
}

/** Extrait toutes les entrées TURN/STUN d'une réponse de signaling. */
export function parseTurnServers(result: unknown): IceServerConfig[] {
  const servers: IceServerConfig[] = [];
  const seen = new Set<string>();

  for (const entry of serverList(result)) {
    const record = asRecord(entry);
    const rawUrls = record
      ? record.Urls ?? record.urls ?? record.Url ?? record.url ?? record.URI ?? record.uri
      : entry;
    const urls = Array.isArray(rawUrls) ? rawUrls : rawUrls ? [rawUrls] : [];
    const username = record
      ? firstString(record.Username, record.username, record.User, record.user, record.UserName, record.userName)
      : undefined;
    const credential = record
      ? firstString(record.Password, record.password, record.Credential, record.credential, record.Pass, record.pass)
      : undefined;

    for (const rawUrl of urls) {
      if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) continue;
      const split = splitCredentials(rawUrl.trim());
      for (const variant of expandTurnUrls(split.url)) {
        const server: IceServerConfig = { urls: variant };
        if (!isStunUrl(variant)) {
          const user = username ?? split.username;
          const secret = credential ?? split.credential;
          if (user) server.username = user;
          if (secret) server.credential = secret;
        }
        const key = `${server.urls}|${server.username ?? ''}|${server.credential ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        servers.push(server);
      }
    }
  }
  return servers;
}

/** Résumé lisible pour le journal : jamais le secret en clair. */
export function describeIceServers(servers: IceServerConfig[]): string[] {
  return servers.map((server) => {
    const auth = server.username ? ` (${server.username}, secret ${server.credential?.length ?? 0} o)` : '';
    return `${server.urls}${auth}`;
  });
}
