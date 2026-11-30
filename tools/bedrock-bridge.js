#!/usr/bin/env node
/**
 * Pont Bedrock pour Technoblade (Realms et serveurs Bedrock).
 *
 * `bedrock-protocol` parle RakNet chiffré, gère la chaîne de connexion
 * Microsoft et le protocole Bedrock : c'est le seul moyen raisonnable de
 * rejoindre un Realm depuis un programme. Ce script l'enveloppe dans le même
 * protocole « lignes JSON » que le pont Mineflayer, pour que le serveur Swift
 * pilote les deux éditions de la même façon.
 *
 * Prérequis :
 *   npm install bedrock-protocol        # RakNet natif (raknet-native)
 *
 * Lancement (fait par technoserver) :
 *   node tools/bedrock-bridge.js
 *
 * Entrée :
 *   {"cmd":"connect","host":"1.2.3.4","port":19132,"username":"TechnoBlade"}
 *   {"cmd":"connect","realm":"1234567","auth":"microsoft"}   # Realm, connexion MS
 *   {"cmd":"say","text":"Technoblade ne meurt jamais."}
 *   {"cmd":"action","id":7,"action":"walk","seconds":3,"yaw":1.57}
 *   {"cmd":"action","id":8,"action":"dig","position":[10,64,10]}
 *   {"cmd":"quit"}
 *
 * Sortie :
 *   {"event":"auth","code":"ABC123","url":"https://..."}   # à afficher
 *   {"event":"spawn","position":[x,y,z],"version":"1.21.90"}
 *   {"event":"chat","username":"Alex","message":"..."}
 *   {"event":"snapshot","position":[x,y,z],"entities":3}
 *   {"event":"log","message":"..."}
 *   {"event":"end","reason":"..."}
 *   {"id":7,"ok":true,"detail":"3,0 s de marche"}
 */

'use strict';

const readline = require('readline');

// Le module est injectable : les tests du pont (et du serveur) utilisent un
// faux client qui respecte la même API, sans réseau ni RakNet.
const MODULE_PATH = process.env.TECHNO_BEDROCK_MODULE || 'bedrock-protocol';

/// Résout le module depuis le dossier du script, puis depuis le dossier courant
/// (cas d'un `npm install bedrock-protocol` à la racine du dépôt) et enfin via
/// `NODE_PATH`.
function loadModule(name) {
  const path = require('path');
  const candidates = [name];
  if (!path.isAbsolute(name)) {
    candidates.push(path.join(process.cwd(), 'node_modules', name));
    if (process.env.NODE_PATH) {
      for (const root of process.env.NODE_PATH.split(path.delimiter)) {
        if (root) candidates.push(path.join(root, name));
      }
    }
  }
  let lastError = null;
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`module ${name} introuvable`);
}

let bedrock;
try {
  bedrock = loadModule(MODULE_PATH);
} catch (error) {
  process.stderr.write(
    `Module introuvable : « ${MODULE_PATH} ». Exécutez « npm install bedrock-protocol » `
      + `à la racine du dépôt, ou indiquez NODE_PATH. (${error.message})\n`
  );
  process.exit(1);
}

let client = null;
let position = { x: 0, y: 64, z: 0 };
let yaw = 0;
let snapshotTimer = null;
let spawnVersion = null;

function emit(object) {
  process.stdout.write(JSON.stringify(object) + '\n');
}

function log(message) {
  emit({ event: 'log', message });
}

function numeric(value, fallback) {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/// Position lisible depuis les différentes formes renvoyées par Bedrock
/// (`{x,y,z}`, `{x,y,z}` imbriqué, vecteur à trois composantes).
function readVector(candidate) {
  if (!candidate) return null;
  if (Array.isArray(candidate) && candidate.length >= 3) {
    return { x: numeric(candidate[0], 0), y: numeric(candidate[1], 64), z: numeric(candidate[2], 0) };
  }
  if (typeof candidate === 'object' && candidate.x !== undefined) {
    return { x: numeric(candidate.x, 0), y: numeric(candidate.y, 64), z: numeric(candidate.z, 0) };
  }
  return null;
}

function rememberPosition(candidate) {
  const vector = readVector(candidate);
  if (vector) position = vector;
}

function snapshot() {
  if (!client) return;
  emit({
    event: 'snapshot',
    position: [Math.round(position.x), Math.round(position.y), Math.round(position.z)],
    yaw: Math.round(yaw * 100) / 100,
    entities: 0,
  });
}

function connect(options) {
  const settings = {
    host: options.host || '127.0.0.1',
    port: options.port || 19132,
    username: options.username || 'TechnoBlade',
    offline: options.offline !== false,
  };
  if (options.version) settings.version = options.version;
  if (process.env.TECHNO_BEDROCK_RAKNET) settings.raknetBackend = process.env.TECHNO_BEDROCK_RAKNET;

  // Realm : bedrock-protocol liste les Realms du compte et choisit celui qu'on
  // lui désigne ; il gère lui-même la connexion Microsoft et la mise en cache
  // des jetons dans `profilesFolder`.
  if (options.realm) {
    settings.offline = false;
    settings.authTitle = options.authTitle || 'Minecraft';
    settings.profilesFolder = options.profilesFolder || require('path').join(
      require('os').homedir(), '.technoblade', 'bedrock-auth'
    );
    settings.realms = {
      pickRealm: (realms) => {
        const wanted = String(options.realm);
        const found = realms.find((realm) => String(realm.id) === wanted || String(realm.name) === wanted);
        if (!found) {
          throw new Error(`Realm « ${wanted} » absent de la liste (${realms.length} trouvés)`);
        }
        return found;
      },
    };
  }

  log(`Connexion Bedrock à ${options.realm ? `Realm ${options.realm}` : `${settings.host}:${settings.port}`}`);

  try {
    client = bedrock.createClient(settings);
  } catch (error) {
    emit({ event: 'end', reason: String(error && error.message ? error.message : error) });
    return;
  }

  if (typeof client.on === 'function') {
    client.on('connect', () => log('Transport RakNet établi'));
    client.on('join', () => log('Authentification acceptée'));
    client.on('start_game', (packet) => {
      rememberPosition(packet && packet.player_position);
      spawnVersion = (packet && packet.version) || spawnVersion;
    });
    client.on('spawn', (packet) => {
      rememberPosition(packet && packet.position);
      emit({
        event: 'spawn',
        position: [Math.round(position.x), Math.round(position.y), Math.round(position.z)],
        version: spawnVersion,
      });
      if (!snapshotTimer) snapshotTimer = setInterval(snapshot, 2000);
    });
    client.on('move_player', (packet) => rememberPosition(packet && packet.position));
    client.on('text', (packet) => {
      const message = packet && packet.message;
      if (typeof message !== 'string' || !message) return;
      emit({ event: 'chat', username: packet.source_name || packet.xuid || '?', message });
    });
    client.on('kick', (reason) => emit({ event: 'end', reason: `expulsé : ${JSON.stringify(reason).slice(0, 200)}` }));
    client.on('close', (reason) => {
      stopTimers();
      emit({ event: 'end', reason: String(reason || 'session fermée') });
    });
    client.on('error', (error) => {
      const message = String(error && error.message ? error.message : error);
      // Le code d'appareil est la seule façon de connecter un Realm sans mot de
      // passe : on le remonte tel quel à l'interface.
      const match = message.match(/https:\/\/[^\s]*?code=([A-Z0-9-]+)/i);
      if (match) emit({ event: 'auth', code: match[1], url: 'https://www.microsoft.com/link' });
      emit({ event: 'end', reason: message });
    });
  }
}

function stopTimers() {
  if (snapshotTimer) clearInterval(snapshotTimer);
  snapshotTimer = null;
}

function say(text) {
  if (!client) return;
  client.queue('text', {
    type: 'chat',
    needs_translation: false,
    source_name: '',
    message: String(text || '').slice(0, 250),
    parameters: [],
    xuid: '',
    platform_chat_id: '',
    filtered_message: '',
  });
}

/// Envoie une position. Les champs varient selon la version du protocole : en
/// cas d'incompatibilité, on remonte l'erreur au lieu de mentir sur l'état.
function sendPosition() {
  if (!client) throw new Error('aucune session Bedrock');
  client.queue('move_player', {
    runtime_id: 0n,
    position,
    pitch: 0,
    yaw,
    head_yaw: yaw,
    mode: 'normal',
    on_ground: true,
    ridden_runtime_id: 0n,
    tick: 0n,
  });
}

async function performAction(message) {
  const action = message.action;
  try {
    if (action === 'walk' || action === 'explore') {
      const seconds = Math.min(10, Math.max(0.2, numeric(message.seconds, 2)));
      const direction = message.yaw !== undefined ? numeric(message.yaw, yaw) : Math.random() * Math.PI * 2;
      yaw = direction;
      const speed = 4.3; // blocs par seconde en marche normale
      const step = 0.25;
      const steps = Math.max(1, Math.round((seconds * speed) / step));
      for (let index = 0; index < steps; index += 1) {
        position = {
          x: position.x + Math.sin(yaw) * step,
          y: position.y,
          z: position.z + Math.cos(yaw) * step,
        };
        sendPosition();
        await new Promise((resolve) => setTimeout(resolve, (seconds * 1000) / steps));
      }
      return { ok: true, detail: `${seconds.toFixed(1)} s de marche, cap ${yaw.toFixed(2)}` };
    }

    if (action === 'dig' || action === 'mineOre' || action === 'gatherWood' || action === 'harvestCrops') {
      const target = readVector(message.position) || {
        x: Math.round(position.x + Math.sin(yaw) * 2),
        y: Math.round(position.y),
        z: Math.round(position.z + Math.cos(yaw) * 2),
      };
      client.queue('player_action', {
        runtime_id: 0n,
        action: 'start_break',
        position: { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) },
        result_position: { x: 0, y: 0, z: 0 },
        face: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 350));
      client.queue('player_action', {
        runtime_id: 0n,
        action: 'stop_break',
        position: { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) },
        result_position: { x: 0, y: 0, z: 0 },
        face: 1,
      });
      return { ok: true, detail: `bloc visé ${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}` };
    }

    if (action === 'wait') {
      const seconds = Math.min(30, Math.max(0.2, numeric(message.seconds, 1)));
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      return { ok: true, detail: 'attente terminée' };
    }

    if (action === 'goHome') {
      return { ok: false, detail: 'retour à la base non géré en Bedrock (pas de pathfinding)' };
    }

    return { ok: false, detail: `action Bedrock non gérée : ${action}` };
  } catch (error) {
    return { ok: false, detail: String(error && error.message ? error.message : error) };
  }
}

const reader = readline.createInterface({ input: process.stdin });
let queue = Promise.resolve();

reader.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return;
  }

  if (message.cmd === 'connect') {
    connect(message);
    return;
  }

  if (message.cmd === 'say') {
    try {
      say(message.text);
    } catch (error) {
      emit({ event: 'log', message: `chat refusé : ${error.message}` });
    }
    return;
  }

  if (message.cmd === 'quit') {
    stopTimers();
    if (client && typeof client.close === 'function') client.close();
    process.exit(0);
  }

  if (message.cmd === 'action') {
    queue = queue.then(async () => {
      const result = await performAction(message);
      emit({ id: message.id, ok: result.ok, detail: result.detail });
    });
  }
});

reader.on('close', () => {
  stopTimers();
  if (client && typeof client.close === 'function') client.close();
});

// `--ping <hôte>` vérifie que RakNet joint un serveur Bedrock (aucune
// connexion, aucun compte) : utile pour diagnostiquer un réseau ou un Realm.
const pingIndex = process.argv.indexOf('--ping');
if (pingIndex >= 0) {
  const host = process.argv[pingIndex + 1];
  if (!host || typeof bedrock.ping !== 'function') {
    process.stdout.write(JSON.stringify({ ok: false, reason: 'hôte ou fonction ping manquant' }) + '\n');
    process.exit(1);
  }
  bedrock.ping({ host, port: numeric(process.argv[pingIndex + 2], 19132) })
    .then((advertisement) => {
      process.stdout.write(JSON.stringify({
        ok: true,
        motd: advertisement.motd,
        version: advertisement.version,
        protocol: advertisement.protocol,
        players: advertisement.playersOnline,
      }) + '\n');
      process.exit(0);
    })
    .catch((error) => {
      process.stdout.write(JSON.stringify({ ok: false, reason: String(error && error.message) }) + '\n');
      process.exit(1);
    });
}

// `--selftest` vérifie le pont sans session : le module est chargé, le
// protocole d'entrée/sortie répond, et les actions inconnues sont refusées.
if (process.argv.includes('--selftest')) {
  (async () => {
    const unknown = await performAction({ action: 'dansVoler' });
    const wait = await performAction({ action: 'wait', seconds: 0.05 });
    const result = {
      module: MODULE_PATH,
      loaded: Boolean(bedrock && bedrock.createClient),
      refusesUnknown: unknown.ok === false,
      handlesWait: wait.ok === true,
    };
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exit(result.loaded && result.refusesUnknown && result.handlesWait ? 0 : 1);
  })();
}
