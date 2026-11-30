'use strict';

/**
 * Faux `bedrock-protocol` pour les tests du pont.
 *
 * Il expose la même surface que la vraie bibliothèque (`createClient` renvoyant
 * un émetteur avec `queue` et `close`) et rejoue une session courte : connexion,
 * arrivée dans le monde, message du serveur. Chaque paquet envoyé par le pont
 * est réémis en `log`, ce qui permet au test de vérifier ce qui part réellement.
 *
 * Usage : TECHNO_BEDROCK_MODULE=./tools/bedrock-stub.js node tools/bedrock-bridge.js
 */

const { EventEmitter } = require('events');

const SPAWN = { x: 10, y: 70, z: -5 };

function createClient(options) {
  const client = new EventEmitter();
  client.options = options;
  client.packets = [];
  client.queue = (name, data) => {
    client.packets.push({ name, data });
    process.stdout.write(JSON.stringify({ event: 'log', message: `paquet ${name}` }) + '\n');
  };
  client.close = () => client.emit('close', 'stub fermé');

  setTimeout(() => {
    client.emit('connect');
    client.emit('join');
    client.emit('start_game', { player_position: SPAWN, version: 'stub-1.0' });
    client.emit('spawn', { position: SPAWN });
    client.emit('text', { message: 'bienvenue dans le monde', source_name: 'Serveur' });
  }, 20);

  return client;
}

function ping() {
  return Promise.resolve({ motd: 'stub', version: 'stub-1.0', protocol: 0 });
}

module.exports = { createClient, ping };
