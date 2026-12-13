import { requireNativeModule } from 'expo-modules-core';

const TechnobladeCore = requireNativeModule('TechnobladeCore');

export function coreVersion(): string {
  return TechnobladeCore.coreVersion();
}

export async function connectRealm(refreshToken: string, realmId: number): Promise<string> {
  return TechnobladeCore.connectRealm(refreshToken, realmId);
}

export function disconnect(): void {
  TechnobladeCore.disconnect();
}

export async function startLogin(): Promise<string> {
  return TechnobladeCore.startLogin();
}

export async function connectRealmOwn(realmId: number): Promise<string> {
  return TechnobladeCore.connectRealmOwn(realmId);
}
