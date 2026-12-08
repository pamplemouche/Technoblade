/**
 * Le compte Microsoft de l'appareil, partagé entre les écrans.
 *
 * Un jeton XSTS ne vit qu'une douzaine d'heures : on le renouvelle avec le
 * jeton de rafraîchissement avant de parler aux Realms, sans redemander de code.
 */

import { Account, AuthError, MicrosoftAuth } from '../auth/microsoft';
import { clearAccount, loadAccount, saveAccount } from '../auth/tokenStore';

const STALE_MS = 10 * 60 * 60 * 1000;

export class AccountStore {
  private account: Account | null = null;
  private loaded = false;
  private readonly listeners: ((account: Account | null) => void)[] = [];
  private readonly auth: MicrosoftAuth;

  constructor(auth: MicrosoftAuth = new MicrosoftAuth()) {
    this.auth = auth;
  }

  get value(): Account | null {
    return this.account;
  }

  subscribe(listener: (account: Account | null) => void): () => void {
    this.listeners.push(listener);
    listener(this.account);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.account);
  }

  async load(): Promise<Account | null> {
    if (!this.loaded) {
      this.account = await loadAccount();
      this.loaded = true;
      this.publish();
    }
    return this.account;
  }

  async connect(account: Account): Promise<void> {
    this.account = account;
    this.loaded = true;
    await saveAccount(account);
    this.publish();
  }

  async disconnect(): Promise<void> {
    this.account = null;
    this.loaded = true;
    await clearAccount();
    this.publish();
  }

  /**
   * Rend un compte utilisable : rafraîchit le jeton s'il est vieux, ou fait
   * remonter l'erreur pour que l'écran demande une reconnexion.
   */
  async fresh(): Promise<Account> {
    const account = this.account ?? (await this.load());
    if (!account) throw new AuthError('account', 'Compte Microsoft non connecté : reconnectez le compte.');
    const missingIdentity = !account.gamertag || !account.xuid;
    const stale =
      !account.obtainedAt || !account.xblToken || missingIdentity || Date.now() - account.obtainedAt >= STALE_MS;
    if (!stale) return account;
    if (!account.refreshToken) {
      if (!account.xblToken) {
        throw new AuthError('account', 'Jeton Xbox Live absent : reconnectez le compte Microsoft.');
      }
      return account;
    }

    const renewed = await this.auth.refresh(account.refreshToken);
    await this.connect(renewed);
    return renewed;
  }
}

export const accountStore = new AccountStore();
