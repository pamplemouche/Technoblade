/**
 * Ordres en français : compréhension, puis exécution avec la carte.
 *
 * Le port factice porte une petite carte (un tronc, un filon de fer) et se
 * souvient de ce qui a été cassé. On vérifie le cycle complet : repérer,
 * s'approcher, casser, constater, recommencer — et abandonner proprement quand
 * il n'y a rien à trouver.
 */

import { describe, expect, it } from 'vitest';
import { parseOrder } from '../src/agent/orders';
import { BotPolicy } from '../src/agent/policy';
import { AgentRunner } from '../src/agent/runner';
import { AgentPort, Vec3 } from '../src/agent/types';

describe('comprendre un ordre', () => {
  it('reconnaît les demandes de bois, quelle que soit la formulation', () => {
    expect(parseOrder('coupe du bois')).toEqual({ kind: 'wood' });
    expect(parseOrder('Va abattre un arbre')).toEqual({ kind: 'wood' });
    expect(parseOrder('tu peux couper des troncs ?')).toEqual({ kind: 'wood' });
  });

  it('reconnaît un minerai et ses variantes de pierre', () => {
    expect(parseOrder('mine du fer')).toMatchObject({ kind: 'mine', material: 'fer' });
    expect(parseOrder('creuse pour trouver du diamant')).toMatchObject({ kind: 'mine', material: 'diamant' });
    expect(parseOrder('cherche du charbon')).toMatchObject({ kind: 'mine', material: 'charbon' });
    expect(parseOrder('MINE DU FER')).toMatchObject({ kind: 'mine', material: 'fer' });
  });

  it('comprend une direction et une distance', () => {
    expect(parseOrder('va au nord')).toEqual({ kind: 'go', direction: 'nord', blocks: 8 });
    expect(parseOrder('marche vers l’est sur 12 blocs')).toEqual({ kind: 'go', direction: 'est', blocks: 12 });
    expect(parseOrder('avance de 30 pas vers le sud')).toEqual({ kind: 'go', direction: 'sud', blocks: 30 });
  });

  it('comprend venir, explorer et s’arrêter', () => {
    expect(parseOrder('viens ici')).toEqual({ kind: 'come' });
    expect(parseOrder('explore un peu')).toEqual({ kind: 'explore' });
    expect(parseOrder('arrête-toi')).toEqual({ kind: 'stop' });
  });

  it('comprend un duel PvP et sa cadence de clics', () => {
    expect(parseOrder('duel')).toEqual({ kind: 'pvp', cps: 20 });
    expect(parseOrder('pvp 20 cps')).toEqual({ kind: 'pvp', cps: 20 });
    expect(parseOrder('combat à 30 cps')).toEqual({ kind: 'pvp', cps: 24 });
    expect(parseOrder('attaque-le')).toEqual({ kind: 'pvp', cps: 20 });
  });

  it('comprend une demande de grimper', () => {
    expect(parseOrder('monte à l’échelle')).toEqual({ kind: 'climb' });
    expect(parseOrder('grimpe sur l’échafaudage')).toEqual({ kind: 'climb' });
    expect(parseOrder('escalade la liane')).toEqual({ kind: 'climb' });
  });

  it('comprend une recherche de stronghold', () => {
    expect(parseOrder('cherche un stronghold')).toEqual({ kind: 'stronghold' });
    expect(parseOrder('ouvre chunkbase')).toEqual({ kind: 'stronghold' });
  });

  it('comprend une demande de carte complète', () => {
    expect(parseOrder('montre la carte du monde')).toEqual({ kind: 'map' });
    expect(parseOrder('carte complète de la seed')).toEqual({ kind: 'map' });
    expect(parseOrder('toutes les structures')).toEqual({ kind: 'map' });
  });

  it('ne devine pas quand il ne comprend pas', () => {
    expect(parseOrder('tu connais la blague du poulet ?')).toBeNull();
    expect(parseOrder('')).toBeNull();
  });
});

interface Recording {
  chats: string[];
  digs: Vec3[];
  moves: Vec3[];
  stopped: number;
}

/** Carte jouet : un tronc à (12, 64, 0), un filon de fer à (4, 60, 0). */
function worldPort(options: { log?: boolean; iron?: boolean; position?: Vec3 } = {}) {
  const seen: Recording = { chats: [], digs: [], moves: [], stopped: 0 };
  const state = {
    position: options.position ?? { x: 0.5, y: 64, z: 0.5 },
    log: options.log !== false ? ({ x: 12, y: 64, z: 0 } as Vec3) : null,
    iron: options.iron !== false ? ({ x: 4, y: 60, z: 0 } as Vec3) : null,
  };

  const port: AgentPort = {
    get joined() {
      return true;
    },
    get position() {
      return state.position;
    },
    health: 20,
    food: 20,
    label: 'realm',
    recentChat: [],
    say: (text) => seen.chats.push(text),
    dig: (target) => {
      seen.digs.push(target);
      if (state.log && same(target, state.log)) state.log = null;
      if (state.iron && same(target, state.iron)) state.iron = null;
      return true;
    },
    moveTo: (target) => {
      seen.moves.push(target);
      // Le port réel avance tout seul : ici, on arrive au point visé.
      state.position = { x: target.x, y: target.y, z: target.z };
      return true;
    },
    eat: () => true,
    attack: () => true,
    respawn: () => undefined,
    nearestBlock: (names) => {
      const wanted = names.some((name) => name.includes('log'));
      if (wanted) return state.log ? { position: state.log, name: 'minecraft:oak_log' } : null;
      return state.iron ? { position: state.iron, name: 'minecraft:iron_ore' } : null;
    },
    blockNameAt: (position) => {
      if (state.log && same(position, state.log)) return 'minecraft:oak_log';
      if (state.iron && same(position, state.iron)) return 'minecraft:iron_ore';
      return 'minecraft:air';
    },
    stopMoving: () => {
      seen.stopped += 1;
    },
  };
  return { port, seen, state };
}

function same(a: Vec3, b: Vec3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

describe('exécuter un ordre', () => {
  it('repère le tronc, s’en approche, le casse, et s’arrête après trois', () => {
    const { port, seen, state } = worldPort();
    const policy = new BotPolicy(port, { random: () => 0.5 });

    const heard = policy.hear('coupe du bois');
    expect(heard[0].text).toContain('couper du bois');
    expect(policy.hasGoal).toBe(true);

    // Un seul tronc sur la carte : trois tours suffisent à épuiser l'objectif.
    for (let step = 0; step < 12 && policy.hasGoal; step += 1) {
      policy.decide();
      if (state.log === null && seen.digs.length > 0) {
        // Le port remet un nouveau tronc pour simuler la forêt.
        if (policy.hasGoal) state.log = { x: 12, y: 64, z: 0 };
      }
    }

    expect(seen.digs.length).toBeGreaterThanOrEqual(3);
    expect(policy.hasGoal).toBe(false);
    expect(seen.stopped).toBeGreaterThan(0);
  });

  it('marche vers le minerai avant de le casser', () => {
    const { port, seen } = worldPort({ log: false });
    const policy = new BotPolicy(port);

    policy.hear('mine du fer');
    policy.decide(); // repère le filon
    policy.decide(); // s'en approche

    expect(seen.moves[0]).toEqual({ x: 4, y: 60, z: 0 });
    expect(seen.digs).toEqual([]);
  });

  it('le dit franchement quand la carte ne contient rien', () => {
    const { port, seen } = worldPort({ log: false, iron: false });
    const policy = new BotPolicy(port);

    policy.hear('mine du diamant');
    const logs = policy.decide();

    expect(logs[0]).toMatchObject({ kind: 'info' });
    expect(logs[0].text).toContain('aucun');
    expect(logs.some((entry) => entry.kind === 'chat')).toBe(true);
    expect(policy.hasGoal).toBe(false);
  });

  it('s’arrête sur ordre, même en pleine tâche', () => {
    const { port, seen } = worldPort();
    const policy = new BotPolicy(port);

    policy.hear('coupe du bois');
    expect(policy.hasGoal).toBe(true);

    const logs = policy.hear('stop');
    expect(policy.hasGoal).toBe(false);
    expect(seen.stopped).toBe(1);
    expect(logs[0].text).toContain('stop');
  });

  it('va dans une direction sans se tromper de signe', () => {
    const { port, seen } = worldPort();
    const policy = new BotPolicy(port);

    policy.hear('va au nord sur 10 blocs');
    policy.decide();

    // Nord = -Z.
    expect(seen.moves[0]).toEqual({ x: 0, y: 64, z: -10 });
  });

  it('laisse les minuteurs de fond tranquilles pendant une tâche', () => {
    const { port, seen } = worldPort();
    const policy = new BotPolicy(port);

    policy.hear('coupe du bois');
    const before = seen.moves.length;

    expect(policy.roam()).toEqual([]);
    expect(policy.mine()).toEqual([]);
    expect(seen.moves.length).toBe(before);
  });

  it('rejoint le joueur le plus proche quand on l’appelle', () => {
    const { port, seen } = worldPort();
    const withPlayer: AgentPort = { ...port, nearestPlayer: () => ({ x: 3, y: 64, z: 3 }) };
    const policy = new BotPolicy(withPlayer);

    policy.hear('viens');
    policy.decide();

    expect(seen.moves[0]).toEqual({ x: 3, y: 64, z: 3 });
  });

  it('donne la main à un ordre manuel, puis la rend à « Laisser jouer »', () => {
    const { port } = worldPort();
    const runner = new AgentRunner({ port, random: () => 0.5 });

    expect(runner.isManual).toBe(false);
    runner.hear('coupe du bois');
    expect(runner.isManual).toBe(true);

    runner.setAutonomy(true);
    expect(runner.isManual).toBe(false);
  });
});
