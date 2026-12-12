import { describe, expect, it } from 'vitest';
import { MAX_CONNECT_ATTEMPTS, isRetryableConnectError, retryDelayMs } from '../src/bedrock/retry';

describe('reprise avant entrée en jeu', () => {
  it('retente les fermetures transitoires du canal', () => {
    expect(isRetryableConnectError('NetherNet fermé : data channel fermé (ice=connected)')).toBe(true);
    expect(isRetryableConnectError('login Bedrock sans réponse après 30 s')).toBe(true);
  });

  it('ne retente pas un refus explicite', () => {
    expect(isRetryableConnectError('login refusé par le serveur : failed_server_full')).toBe(false);
    expect(isRetryableConnectError('Jeton NetherNet incomplet : reconnectez le compte Microsoft.')).toBe(false);
    expect(isRetryableConnectError('CONNECTRESPONSE sans a=identity')).toBe(false);
  });

  it('borne les tentatives et espace les essais', () => {
    expect(MAX_CONNECT_ATTEMPTS).toBe(3);
    expect(retryDelayMs(1)).toBe(2_000);
    expect(retryDelayMs(2)).toBe(4_000);
  });
});
