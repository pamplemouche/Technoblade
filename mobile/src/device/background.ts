/**
 * Maintien en vie de la session (version web/tests : sans effet).
 *
 * Sur iOS et Android, la version `.native.ts` prend le relais.
 */

export interface BackgroundStatus {
  supported: boolean;
  keepAwake: boolean;
  audioLoop: boolean;
}

export const backgroundSupported = false;

export async function startBackgroundSession(): Promise<BackgroundStatus> {
  return { supported: false, keepAwake: false, audioLoop: false };
}

export async function stopBackgroundSession(): Promise<void> {
  // rien à faire hors iOS/Android
}
