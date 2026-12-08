/**
 * Hermes n'expose pas toujours `crypto.getRandomValues` : @noble/curves en a
 * besoin pour générer la paire P-384 du client Bedrock. Le module natif remplit
 * `global.crypto` ; on recopie la même fonction sur `globalThis.crypto` pour
 * couvrir les deux formes utilisées par les moteurs JS et les bibliothèques.
 */

import 'react-native-get-random-values';

const runtimeGlobal = typeof globalThis !== 'undefined' ? globalThis : global;
const legacyGlobal = typeof global !== 'undefined' ? global : runtimeGlobal;
const crypto = runtimeGlobal.crypto?.getRandomValues ? runtimeGlobal.crypto : legacyGlobal.crypto;

if (!crypto || typeof crypto.getRandomValues !== 'function') {
  throw new Error(
    'crypto.getRandomValues indisponible : vérifiez react-native-get-random-values et reconstruisez l’application.',
  );
}

function install(target) {
  if (!target) return;
  if (target.crypto && typeof target.crypto.getRandomValues === 'function') return;
  // `globalThis.crypto` peut être un objet en lecture seule mais mutable.
  if (target.crypto && typeof target.crypto === 'object') {
    try {
      target.crypto.getRandomValues = crypto.getRandomValues;
    } catch {
      // On tentera le remplacement complet juste après.
    }
  }
  if (target.crypto && typeof target.crypto.getRandomValues === 'function') return;
  try {
    target.crypto = crypto;
  } catch {
    // Propriété en lecture seule : elle est déjà utilisable dans ce moteur.
  }
}

install(runtimeGlobal);
install(legacyGlobal);

if (!runtimeGlobal.crypto?.getRandomValues || !legacyGlobal.crypto?.getRandomValues) {
  throw new Error(
    'crypto.getRandomValues indisponible sur globalThis et global : reconstruisez l’application native.',
  );
}
