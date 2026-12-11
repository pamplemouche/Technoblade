/**
 * Détection NetherNet : `GET /v1/join` sur le port TCP du serveur.
 *
 * Un serveur RakNet n'écoute que l'UDP : la requête échoue vite. Un serveur
 * Bedrock 26.60+ répond en JSON et annonce son protocole. Les serveurs publics
 * (Aternos, CubeCraft) imposent HTTPS ; les serveurs locaux restent en HTTP.
 * Aucun WebRTC n'est ouvert ici, donc la détection ne consomme pas de session.
 */

import { NetherNetInfo } from './nethernetTypes';

export async function probeNetherNet(host: string, port: number, timeoutMs = 2_000): Promise<NetherNetInfo | null> {
  // Les serveurs publics (Aternos, CubeCraft…) répondent en HTTPS et renvoient
  // 426 sur HTTP ; les serveurs locaux restent souvent en HTTP clair. On essaie
  // les deux, sans considérer un 200 HTML comme un serveur NetherNet.
  for (const secure of [false, true]) {
    const info = await probeOne(host, port, secure, timeoutMs);
    if (info) return info;
  }
  return null;
}

async function probeOne(host: string, port: number, secure: boolean, timeoutMs: number): Promise<NetherNetInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${secure ? 'https' : 'http'}://${host}:${port}/v1/join`, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (!text) return null; // un 200 vide peut venir de n'importe quel serveur web
    try {
      const body = JSON.parse(text) as NetherNetInfo;
      if (!body || typeof body !== 'object') return null;
      const plausible =
        typeof body.protocol === 'number' || typeof body.version === 'string' || typeof body.name === 'string';
      return plausible ? { ...body, secure } : null;
    } catch {
      return null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
