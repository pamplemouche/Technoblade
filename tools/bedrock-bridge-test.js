#!/usr/bin/env node
/**
 * Test du pont Bedrock, sans réseau et sans RakNet.
 *
 * Le pont est lancé avec `TECHNO_BEDROCK_MODULE` pointant sur
 * `tools/bedrock-stub.js` : on vérifie le protocole lignes JSON (connexion,
 * arrivée dans le monde, chat, marche, arrêt) et non la bibliothèque externe.
 *
 *   node tools/bedrock-bridge-test.js
 */

'use strict';

const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');

const BRIDGE = path.join(__dirname, 'bedrock-bridge.js');
const STUB = path.join(__dirname, 'bedrock-stub.js');

const events = [];
let buffer = '';

const child = spawn(process.execPath, [BRIDGE], {
  env: { ...process.env, TECHNO_BEDROCK_MODULE: STUB },
  stdio: ['pipe', 'pipe', 'inherit'],
});

child.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    events.push(JSON.parse(line));
  }
});

function send(object) {
  child.stdin.write(JSON.stringify(object) + '\n');
}

function waitFor(predicate, label, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const found = events.find(predicate);
      if (found) return resolve(found);
      if (Date.now() - started > timeout) return reject(new Error(`délai dépassé : ${label}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

async function main() {
  send({ cmd: 'connect', host: '127.0.0.1', port: 19132, username: 'TechnoBlade', offline: true });

  const spawnEvent = await waitFor((event) => event.event === 'spawn', 'spawn');
  assert.deepStrictEqual(spawnEvent.position, [10, 70, -5], 'position d’apparition');
  assert.strictEqual(spawnEvent.version, 'stub-1.0', 'version du monde');

  const chat = await waitFor((event) => event.event === 'chat', 'chat reçu');
  assert.strictEqual(chat.message, 'bienvenue dans le monde');

  send({ cmd: 'say', text: 'Technoblade ne meurt jamais.' });
  await waitFor((event) => event.event === 'log' && event.message === 'paquet text', 'chat envoyé');

  send({ cmd: 'action', id: 1, action: 'walk', seconds: 0.3, yaw: 0 });
  const walk = await waitFor((event) => event.id === 1, 'marche');
  assert.strictEqual(walk.ok, true, 'la marche doit réussir');
  await waitFor((event) => event.event === 'log' && event.message === 'paquet move_player', 'déplacement envoyé');

  send({ cmd: 'action', id: 2, action: 'dig', position: [3, 64, 4] });
  const dig = await waitFor((event) => event.id === 2, 'minage');
  assert.strictEqual(dig.ok, true, 'le minage doit réussir');
  await waitFor((event) => event.event === 'log' && event.message === 'paquet player_action', 'bloc visé');

  send({ cmd: 'action', id: 3, action: 'danser' });
  const unknown = await waitFor((event) => event.id === 3, 'action inconnue');
  assert.strictEqual(unknown.ok, false, 'une action inconnue est refusée');

  const snapshot = await waitFor((event) => event.event === 'snapshot', 'instantané');
  assert.strictEqual(snapshot.position.length, 3);

  send({ cmd: 'quit' });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.strictEqual(code, 0, 'sortie propre');

  console.log(`pont Bedrock : ${events.length} événements, protocole vérifié`);
}

main().catch((error) => {
  console.error('échec du test du pont Bedrock :', error.message);
  try { child.kill(); } catch (e) { /* déjà terminé */ }
  process.exit(1);
});
