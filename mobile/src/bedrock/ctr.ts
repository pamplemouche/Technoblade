/**
 * AES-256 en mode compteur, en flux continu.
 *
 * Bedrock chiffre chaque message avec AES-GCM mais n'envoie jamais l'étiquette
 * d'authentification : le chiffreur ne fait donc que le CTR de GCM, avec un
 * compteur qui démarre à 2 (le bloc 1 est réservé à J0) et **continue** d'un
 * message au suivant. C'est ce flux continu, et non un CTR par message, que
 * reproduit ce module.
 */

import { ecb } from '@noble/ciphers/aes.js';

export type Stream = (data: Uint8Array) => Uint8Array;

export function aesCtrStream(key: Uint8Array, iv: Uint8Array): Stream {
  // L'IV Bedrock fait 16 octets (nonce de 12 + compteur 2). Un IV de 12
  // octets reste accepté pour les anciens appels : on ajoute le compteur.
  const base = new Uint8Array(16);
  base.set(iv.subarray(0, 12), 0);
  if (iv.length >= 16) base.set(iv.subarray(12, 16), 12);
  else base.set([0, 0, 0, 2], 12);
  let counter = ((base[12] << 24) | (base[13] << 16) | (base[14] << 8) | base[15]) >>> 0;
  /** Position dans le flux de clé : il ne se coupe pas entre deux messages. */
  let used = 0;
  let keystream = new Uint8Array(0);

  return (data: Uint8Array): Uint8Array => {
    const output = new Uint8Array(data.length);
    let index = 0;

    while (index < data.length) {
      if (used >= keystream.length) {
        const blocks = Math.max(1, Math.ceil((data.length - index) / 16));
        const counters = new Uint8Array(blocks * 16);
        for (let block = 0; block < blocks; block += 1) {
          counters.set(base, block * 16);
          const value = (counter + block) >>> 0;
          counters[block * 16 + 12] = (value >>> 24) & 0xff;
          counters[block * 16 + 13] = (value >>> 16) & 0xff;
          counters[block * 16 + 14] = (value >>> 8) & 0xff;
          counters[block * 16 + 15] = value & 0xff;
        }
        keystream = ecb(key, { disablePadding: true }).encrypt(counters);
        counter = (counter + blocks) >>> 0;
        used = 0;
      }

      const take = Math.min(keystream.length - used, data.length - index);
      for (let step = 0; step < take; step += 1) output[index + step] = data[index + step] ^ keystream[used + step];
      used += take;
      index += take;
    }

    return output;
  };
}
