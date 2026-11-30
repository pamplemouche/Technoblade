#!/usr/bin/env node
/**
 * Pont Mineflayer pour Technoblade.
 *
 * Ce script laisse un bot Node (mineflayer) jouer à Minecraft, piloté par
 * l'application Swift via des lignes JSON sur stdin/stdout. Il donne au bot
 * un pathfinding complet, l'inventaire, le minage et le combat.
 *
 * Prérequis :
 *   npm install mineflayer mineflayer-pathfinder
 *   (facultatif : npm install mineflayer-collectblock mineflayer-pvp)
 *
 * Lancement (fait automatiquement par l'application, option « pont Mineflayer ») :
 *   node tools/mineflayer-bridge.js
 *
 * Protocole :
 *   entrée  {"cmd":"connect","host":"127.0.0.1","port":25565,"username":"Technoblade"}
 *           {"cmd":"action","id":3,"action":"gatherWood","count":2}
 *           {"cmd":"say","text":"Technoblade ne meurt jamais."}
 *           {"cmd":"quit"}
 *   sortie  {"event":"spawn"} {"event":"snapshot","position":[x,y,z],...}
 *           {"event":"chat","username":"...","message":"..."}
 *           {"id":3,"ok":true,"detail":"2 arbres"}
 */

'use strict';

const readline = require('readline');

let mineflayer;
let pathfinderModule;
let collectBlockModule = null;
let pvpModule = null;

try {
  mineflayer = require('mineflayer');
  pathfinderModule = require('mineflayer-pathfinder');
  try { collectBlockModule = require('mineflayer-collectblock'); } catch (e) { collectBlockModule = null; }
  try { pvpModule = require('mineflayer-pvp'); } catch (e) { pvpModule = null; }
} catch (error) {
  process.stderr.write(
    'Dépendances manquantes : exécutez « npm install mineflayer mineflayer-pathfinder ».\n'
  );
  process.exit(1);
}

const { pathfinder, Movements, goals } = pathfinderModule;
const { GoalNear, GoalBlock } = goals;

let bot = null;
let spawnPoint = null;
let snapshotTimer = null;

function emit(object) {
  process.stdout.write(JSON.stringify(object) + '\n');
}

function log(message) {
  emit({ event: 'log', message });
}

function snapshot() {
  if (!bot || !bot.entity) return;
  const position = bot.entity.position;
  const entities = Object.values(bot.entities || {}).filter((entity) => {
    if (!entity || !entity.position || entity === bot.entity) return false;
    return entity.position.distanceTo(position) < 12;
  }).length;
  emit({
    event: 'snapshot',
    position: [Math.round(position.x), Math.round(position.y), Math.round(position.z)],
    health: bot.health,
    food: bot.food,
    chunks: Object.keys(bot.world && bot.world.columns ? bot.world.columns : {}).length,
    entities,
  });
}

function connect(options) {
  const settings = {
    host: options.host || '127.0.0.1',
    port: options.port || 25565,
    username: options.username || 'Technoblade',
    auth: 'offline',
  };
  if (options.version) settings.version = options.version;

  bot = mineflayer.createBot(settings);
  bot.loadPlugin(pathfinder);
  if (collectBlockModule && collectBlockModule.plugin) bot.loadPlugin(collectBlockModule.plugin);
  if (pvpModule && pvpModule.plugin) bot.loadPlugin(pvpModule.plugin);

  bot.once('spawn', () => {
    spawnPoint = bot.entity.position.clone();
    const movements = new Movements(bot);
    movements.canDig = true;
    bot.pathfinder.setMovements(movements);
    emit({ event: 'spawn' });
    snapshot();
    snapshotTimer = setInterval(snapshot, 2000);
  });

  bot.on('chat', (username, message) => {
    if (username === bot.username) return;
    emit({ event: 'chat', username, message });
  });

  bot.on('death', () => {
    emit({ event: 'died' });
    setTimeout(() => { try { bot.respawn(); } catch (e) {} }, 1500);
  });

  bot.on('kicked', (reason) => emit({ event: 'end', reason: String(reason) }));
  bot.on('error', (error) => emit({ event: 'end', reason: String(error && error.message ? error.message : error) }));
  bot.on('end', (reason) => {
    if (snapshotTimer) clearInterval(snapshotTimer);
    emit({ event: 'end', reason: String(reason || 'fin de session') });
  });
}

function nearestBlock(names, maxDistance = 32) {
  if (!bot) return null;
  const ids = new Set();
  names.forEach((name) => {
    const block = bot.registry.blocksByName[name];
    if (block) ids.add(block.id);
  });
  return bot.findBlock({ matching: (block) => ids.has(block.type), maxDistance });
}

async function gotoBlock(block, reach = 2) {
  if (!block) return false;
  await bot.pathfinder.goto(new GoalNear(block.position.x, block.position.y, block.position.z, reach));
  return true;
}

async function digBlock(block) {
  if (!block) return false;
  await gotoBlock(block, 2);
  if (collectBlockModule && bot.collectBlock) {
    await bot.collectBlock.collect(block, { ignoreNoPath: true });
    return true;
  }
  await bot.dig(block, true);
  return true;
}

const LOGS = ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log',
              'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'];
const ORES = ['coal_ore', 'iron_ore', 'copper_ore', 'gold_ore', 'redstone_ore',
              'lapis_ore', 'diamond_ore', 'emerald_ore', 'deepslate_diamond_ore'];
const CROPS = ['wheat', 'potatoes', 'carrots', 'beetroots'];

async function performAction(message) {
  const action = message.action;
  const count = message.count || 1;

  try {
    if (action === 'gatherWood') {
      let done = 0;
      for (let index = 0; index < count; index += 1) {
        const block = nearestBlock(LOGS, 48);
        if (!block) break;
        await digBlock(block);
        done += 1;
      }
      return { ok: done > 0, detail: `${done} arbre(s)` };
    }

    if (action === 'mineOre') {
      let done = 0;
      for (let index = 0; index < count; index += 1) {
        const block = nearestBlock(ORES, 32);
        if (!block) break;
        await digBlock(block);
        done += 1;
      }
      return { ok: done > 0, detail: `${done} minerai(s)` };
    }

    if (action === 'harvestCrops') {
      let done = 0;
      for (let index = 0; index < count; index += 1) {
        const block = nearestBlock(CROPS, 24);
        if (!block) break;
        await digBlock(block);
        done += 1;
      }
      return { ok: done > 0, detail: `${done} culture(s)` };
    }

    if (action === 'explore') {
      const distance = message.blocks || 32;
      const angle = Math.random() * Math.PI * 2;
      const target = bot.entity.position.offset(Math.cos(angle) * distance, 0, Math.sin(angle) * distance);
      await bot.pathfinder.goto(new GoalNear(target.x, target.y, target.z, 2));
      return { ok: true, detail: 'exploration terminée' };
    }

    if (action === 'fight') {
      const radius = message.radius || 8;
      const origin = bot.entity.position;
      const hostiles = Object.values(bot.entities).filter((entity) => {
        if (!entity || !entity.position || entity === bot.entity) return false;
        if (!entity.kind || entity.kind.indexOf('Hostile') < 0) return false;
        return entity.position.distanceTo(origin) <= radius;
      });
      if (hostiles.length === 0) return { ok: false, detail: 'aucune cible' };
      const target = hostiles[0];
      if (bot.pvp && bot.pvp.attack) {
        bot.pvp.attack(target);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        bot.pvp.stop();
      } else {
        await bot.pathfinder.goto(new GoalBlock(target.position.x, target.position.y, target.position.z));
        for (let hit = 0; hit < 4; hit += 1) {
          bot.attack(target);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      return { ok: true, detail: 'combat terminé' };
    }

    if (action === 'eat') {
      const food = bot.inventory.items().find((item) => item.name.indexOf('cooked') >= 0 ||
        ['bread', 'apple', 'carrot', 'potato', 'baked_potato'].includes(item.name));
      if (!food) return { ok: false, detail: 'rien à manger' };
      await bot.equip(food, 'hand');
      await bot.consume();
      return { ok: true, detail: 'repas terminé' };
    }

    if (action === 'goHome') {
      if (!spawnPoint) return { ok: false, detail: 'base inconnue' };
      await bot.pathfinder.goto(new GoalNear(spawnPoint.x, spawnPoint.y, spawnPoint.z, 2));
      return { ok: true, detail: 'retour à la base' };
    }

    if (action === 'wait') {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, (message.seconds || 1) * 1000)));
      return { ok: true, detail: 'attente terminée' };
    }

    return { ok: false, detail: `action inconnue : ${action}` };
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
    if (bot) bot.chat(String(message.text || '').slice(0, 250));
    return;
  }

  if (message.cmd === 'quit') {
    if (snapshotTimer) clearInterval(snapshotTimer);
    if (bot) bot.quit();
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
  if (snapshotTimer) clearInterval(snapshotTimer);
  if (bot) bot.quit();
});
