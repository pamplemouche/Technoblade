/**
 * Rangement des jetons hors du code de l'app (version navigateur/Node).
 *
 * Sur l'appareil, `tokenStore.native.ts` utilise expo-secure-store (Keychain
 * sur iOS, Keystore sur Android) : un jeton XSTS ne doit pas traîner en clair.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Account } from './microsoft';

const KEY = 'technoblade.account.v1';

export async function loadAccount(): Promise<Account | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Account) : null;
  } catch {
    return null;
  }
}

export async function saveAccount(account: Account): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(account));
}

export async function clearAccount(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
