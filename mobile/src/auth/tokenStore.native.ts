/**
 * Jetons dans le trousseau du système : Keychain (iOS) / Keystore (Android).
 */

import * as SecureStore from 'expo-secure-store';
import { Account } from './microsoft';

const KEY = 'technoblade.account.v1';

export async function loadAccount(): Promise<Account | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    return raw ? (JSON.parse(raw) as Account) : null;
  } catch {
    return null;
  }
}

export async function saveAccount(account: Account): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(account), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function clearAccount(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}
