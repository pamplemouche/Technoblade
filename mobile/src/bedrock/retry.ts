/**
 * Reprise automatique avant l'entrée en jeu.
 *
 * Les Realms NetherNet ferment parfois le data channel pendant le login,
 * sans code ni raison, alors que WebRTC est connecté. Un nouvel essai complet
 * (nouveau join, nouvelle identité, nouveau canal) passe le plus souvent.
 * On ne retente que ces fermetures transitoires, jamais un refus explicite
 * (login refusé, jeton invalide, version incompatible).
 */

export const MAX_CONNECT_ATTEMPTS = 3;

export function isRetryableConnectError(message: string): boolean {
  return (
    /data channel fermé/i.test(message) ||
    /NetherNet fermé/i.test(message) ||
    /login Bedrock sans réponse/i.test(message) ||
    /signaling fermé/i.test(message)
  );
}

/** Pause avant la tentative suivante : 2 s, puis 4 s. */
export function retryDelayMs(attempt: number): number {
  return attempt * 2_000;
}
