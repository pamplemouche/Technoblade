/**
 * La politique de jeu, testée sur un port factice : aucune socket, aucune
 * horloge. C'est la même politique pour Java Edition et pour Bedrock, donc ces
 * tests protègent les deux agents.
 */

import { describe, expect, it } from 'vitest';
import { BotPolicy } from '../src/agent/policy';
import { AgentPort, Vec3 } from '../src/agent/types';

interface Recording {
  chats: string[];
  digs: Vec3[];
  moves: { target: Vec3; yaw?: number }[];
  eats: number;
  attacks: number;
  respawns: number;
}

function fakePort(overrides: Partial<AgentPort> = {}): { port: AgentPort; seen: Recording } {
  const seen: Recording = { chats: [], digs: [], moves: [], eats: 0, attacks: 0, respawns: 0 };
  const port: AgentPort = {
    joined: true,
    position: { x: 8.5, y: 64, z: -3.2 },
    health: 20,
    food: 20,
    label: '127.0.0.1:19132',
    recentChat: [],
    say: (text) => seen.chats.push(text),
    dig: (target) => {
      seen.digs.push(target);
      return true;
    },
    moveTo: (target, yaw) => {
      seen.moves.push({ target, yaw });
      return true;
    },
    eat: () => {
      seen.eats += 1;
      return true;
    },
    attack: () => {
      seen.attacks += 1;
      return true;
    },
    respawn: () => {
      seen.respawns += 1;
    },
    ...overrides,
  };
  return { port, seen };
}

describe('politique de l’agent', () => {
  it('creuse le bloc sous ses pieds et le raconte', () => {
    const { port, seen } = fakePort();
    const policy = new BotPolicy(port);

    const logs = policy.mine();

    expect(seen.digs).toEqual([{ x: 8, y: 63, z: -4 }]);
    expect(logs[0]).toMatchObject({ kind: 'action', text: 'mine en (8, 63, -4)' });
    expect(policy.action).toBe('mineOre');
  });

  it('avance de trois blocs et tourne vers la cible', () => {
    const { port, seen } = fakePort();
    const policy = new BotPolicy(port, { random: () => 0.9 });

    policy.roam();

    expect(seen.moves).toHaveLength(1);
    expect(seen.moves[0].target).toEqual({ x: 11.5, y: 64, z: -3.2 });
    expect(seen.moves[0].yaw).toBe(90);
    expect(policy.action).toBe('explore');
  });

  it('se replie quand la vie est basse, et le dit', () => {
    const { port, seen } = fakePort({ health: 3 });
    const policy = new BotPolicy(port);

    const logs = policy.decide();

    expect(policy.action).toBe('goHome');
    expect(seen.moves).toHaveLength(0);
    expect(logs.map((entry) => entry.kind)).toEqual(['action', 'chat']);
    expect(logs[1].text.length).toBeGreaterThan(0);
  });

  it('mange quand la satiété descend', () => {
    const { port, seen } = fakePort({ food: 4 });
    const policy = new BotPolicy(port);

    policy.decide();

    expect(seen.eats).toBe(1);
    expect(policy.action).toBe('eat');
  });

  it('frappe un monstre à portée avant de penser au travail', () => {
    const { port, seen } = fakePort({ food: 4, nearestHostile: () => ({ x: 10, y: 64, z: 0 }) });
    const policy = new BotPolicy(port);

    policy.decide();

    expect(seen.attacks).toBe(1);
    expect(seen.eats).toBe(0);
    expect(policy.action).toBe('fight');
  });

  it('pilote un vrai combat contre un monstre, sans redémarrer à chaque tick', () => {
    let active = true;
    let starts = 0;
    const { port, seen } = fakePort({
      nearestHostile: () => ({ x: 10, y: 64, z: 0 }),
      startCombat: (kind, cps) => {
        starts += 1;
        expect(kind).toBe('mob');
        expect(cps).toBe(16);
        return true;
      },
      pvpActive: () => active,
    });
    const policy = new BotPolicy(port);

    const first = policy.decide();
    expect(starts).toBe(1);
    expect(seen.attacks).toBe(0);
    expect(first[0].text).toContain('combat');

    policy.decide();
    expect(starts).toBe(1);

    active = false;
    const finished = policy.decide();
    expect(finished[0].text).toContain('terminé');
  });

  it('monte une échelle jusqu’au sommet', () => {
    const { port, seen } = fakePort({
      nearestBlock: (names) =>
        names.includes('minecraft:ladder')
          ? { position: { x: 2, y: 64, z: 0 }, name: 'minecraft:ladder' }
          : null,
      blockNameAt: (position) =>
        position.x === 2 && position.z === 0 && position.y >= 64 && position.y <= 66
          ? 'minecraft:ladder'
          : 'minecraft:air',
    });
    const policy = new BotPolicy(port);

    policy.hear('monte à l’échelle');
    const logs = policy.decide();
    policy.decide();

    expect(logs[0].text).toContain('grimpe');
    expect(seen.moves[0].target).toEqual({ x: 2, y: 66, z: 0 });
    expect(policy.action).toBe('climb');
  });

  it('monte un échafaudage jusqu’à sa plateforme', () => {
    const { port, seen } = fakePort({
      nearestBlock: (names) =>
        names.includes('minecraft:scaffolding')
          ? { position: { x: 3, y: 64, z: 1 }, name: 'minecraft:scaffolding' }
          : null,
      blockNameAt: (position) =>
        position.x === 3 && position.z === 1 && position.y >= 64 && position.y <= 66
          ? 'minecraft:scaffolding'
          : 'minecraft:air',
    });
    const policy = new BotPolicy(port);

    policy.hear('grimpe sur l’échafaudage');
    policy.decide();
    policy.decide();

    expect(seen.moves[0].target).toEqual({ x: 3, y: 67, z: 1 });
  });

  it('grignote quand on le lui demande, même sans faim connue', () => {
    const { port, seen } = fakePort();
    const policy = new BotPolicy(port);

    const logs = policy.feed();

    expect(seen.eats).toBe(1);
    expect(logs[0]).toMatchObject({ kind: 'action', text: 'je grignote quelque chose' });
    expect(policy.action).toBe('eat');
  });

  it('répond au chat quand on lui parle', () => {
    const { port, seen } = fakePort({ recentChat: ['tu viens de mourir ?'] });
    const policy = new BotPolicy(port, { random: () => 0.1 });

    const logs = policy.chatter();

    expect(logs).toHaveLength(1);
    expect(logs[0].kind).toBe('chat');
    expect(logs[0].text.length).toBeGreaterThan(0);
  });

  it('obéit aux ordres de l’interface', () => {
    const { port, seen } = fakePort();
    const policy = new BotPolicy(port, { random: () => 0.2 });

    policy.order('walk', 5);
    policy.order('dig');
    policy.order('wait');

    expect(seen.moves[0].target.x).toBe(3.5);
    expect(seen.digs).toHaveLength(1);
    expect(policy.action).toBe('wait');
  });

  it('respawn après une mort', () => {
    const { port, seen } = fakePort();
    const policy = new BotPolicy(port);

    policy.onDeath();

    expect(seen.respawns).toBe(1);
  });

  it('ne fait rien quand la session est fermée', () => {
    const { port, seen } = fakePort({ joined: false });
    const policy = new BotPolicy(port);

    expect(policy.mine()).toEqual([]);
    expect(policy.roam()).toEqual([]);
    expect(policy.chatter()).toEqual([]);
    expect(seen.digs).toEqual([]);
    expect(seen.moves).toEqual([]);
  });
});
