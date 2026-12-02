/**
 * Détection NetherNet : `GET /v1/join` sur le port TCP du serveur.
 *
 * Un serveur RakNet n'écoute que l'UDP : la requête échoue vite. Un serveur
 * Bedrock 26.60+ répond en JSON et annonce son protocole. Aucun WebRTC n'est
 * ouvert ici, donc la détection ne consomme pas de session.
 */

import { NetherNetInfo } from './nethernetTypes';

export async function probeNetherNet(host: string, port: number, timeoutMs = 2_000): Promise<NetherNetInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://${host}:${port}/v1/join`, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (!text) return {};
    try {
      const body = JSON.parse(text) as NetherNetInfo;
      return body && typeof body === 'object' ? body : {};
    } catch {
      return {};
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
