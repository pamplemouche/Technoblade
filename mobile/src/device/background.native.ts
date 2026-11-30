/**
 * Empêche le système de mettre la session en veille.
 *
 * - `expo-keep-awake` : l'écran ne s'éteint plus tant que le bot tourne.
 * - `expo-audio` : une boucle de silence avec l'audio d'arrière-plan activé
 *   garde le processus vivant quand l'application passe en arrière-plan
 *   (équivalent de `UIBackgroundModes: audio` sur iOS, service de premier plan
 *   audio sur Android).
 *
 * Une session TCP ne survit pas à une suspension complète : c'est ce maintien
 * qui l'évite, et il est coupé dès que le bot s'arrête.
 */

import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

export interface BackgroundStatus {
  supported: boolean;
  keepAwake: boolean;
  audioLoop: boolean;
}

const TAG = "technoblade-bot";
let player: ReturnType<typeof createAudioPlayer> | null = null;

export const backgroundSupported = true;

export async function startBackgroundSession(): Promise<BackgroundStatus> {
  const status: BackgroundStatus = { supported: true, keepAwake: false, audioLoop: false };

  try {
    await activateKeepAwakeAsync(TAG);
    status.keepAwake = true;
  } catch {
    status.keepAwake = false;
  }

  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "mixWithOthers"
    });
    if (!player) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      player = createAudioPlayer(require("../../assets/silence.wav"));
      player.loop = true;
      player.volume = 0.001;
    }
    player.play();
    status.audioLoop = true;
  } catch {
    status.audioLoop = false;
  }

  return status;
}

export async function stopBackgroundSession(): Promise<void> {
  try {
    deactivateKeepAwake(TAG);
  } catch {
    // déjà relâché
  }
  try {
    player?.pause();
    player?.remove();
  } catch {
    // le lecteur a pu être libéré par le système
  }
  player = null;
}
