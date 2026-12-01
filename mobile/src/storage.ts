import AsyncStorage from '@react-native-async-storage/async-storage';

const SERVER_KEY = 'technoblade.server';

// Adresse par défaut : surchargeable au build (`EXPO_PUBLIC_SERVER_URL`) ou dans
// l'app quand le serveur est injoignable.
export const DEFAULT_SERVER = process.env.EXPO_PUBLIC_SERVER_URL ?? 'http://192.168.1.10:8787';

export async function loadServerUrl(): Promise<string> {
  const stored = await AsyncStorage.getItem(SERVER_KEY);
  return stored ?? DEFAULT_SERVER;
}

export async function saveServerUrl(url: string): Promise<void> {
  await AsyncStorage.setItem(SERVER_KEY, url);
}
