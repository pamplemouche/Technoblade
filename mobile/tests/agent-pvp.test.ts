/**
 * La politique face au PvP et aux strongholds : elle lance le duel, surveille
 * la vie, s'arrête proprement, et annonce la carte sans promettre l'exact.
 */

import { describe, expect, it } from 'vitest';
import { BotPolicy } from '../src/agent/policy';
import { AgentPort, Vec3 } from '../src/agent/types';

function pvpPort(options: { health?: number; stronghold?: boolean; start?: boolean } = {}) {
  const calls = {
    starts: [] as number[],
    stops: 0,
    eats: 0,
    chats: [] as string[],
  };
  let health = options.health ?? 20;
  let active = false;

  const port: AgentPort = {
    get joined() {
      return true;
    },
    position: { x: 0, y: 64, z: 0 },
    get health() {
      return health;
    },
    food: 20,
    label: 'realm',
    recentChat: [],
    say: (text) => calls.chats.push(text),
    dig: () => true,
    moveTo: () => true,
    eat: () => {
      calls.eats += 1;
      return true;
    },
    attack: () => true,
    respawn: () => undefined,
    nearestBlock: () => null,
    blockNameAt: () => null,
    startPvp: (cps) => {
      calls.starts.push(cps ?? 20);
      if (options.start === false) return false;
      active = true;
      return true;
    },
    stopPvp: () => {
      calls.stops += 1;
      active = false;
    },
    pvpActive: () => active,
    stronghold:
      options.stronghold === false
        ? () => null
        : () => ({
            position: { x: 720, y: 32, z: -320 } as Vec3,
            distance: 788,
            url: 'https://www.chunkbase.com/apps/stronghold-finder#seed=42&platform=bedrock_1_21_60',
          }),
    chunkbaseMapUrl: () =>
      options.stronghold === false
        ? null
        : 'https://www.chunkbase.com/apps/seed-map#seed=42&platform=bedrock_1_21_60',
  };

  return {
    port,
    calls,
    setHealth(value: number) {
      health = value;
    },
    setActive(value: boolean) {
      active = value;
    },
  };
}

describe('politique PvP', () => {
  it('lance un duel à la cadence demandée', () => {
    const { port, calls } = pvpPort();
    const policy = new BotPolicy(port, { random: () => 0.5 });

    const logs = policy.hear('duel 20 cps');

    expect(calls.starts).toEqual([20]);
    expect(policy.hasGoal).toBe(true);
    expect(logs.some((entry) => entry.text.includes('duel lancé à 20'))).toBe(true);
  });

  it('n’annonce pas un duel quand personne n’est à portée', () => {
    const { port, calls } = pvpPort({ start: false });
    const policy = new BotPolicy(port, { random: () => 0.5 });

    const logs = policy.hear('duel');

    expect(calls.starts).toEqual([20]);
    expect(policy.hasGoal).toBe(false);
    expect(logs.some((entry) => entry.text.includes('aucun joueur à portée'))).toBe(true);
    const chat = logs.find((entry) => entry.kind === 'chat');
    expect(chat?.text).toContain('Personne à portée');
  });

  it('ne fait rien d’autre pendant le duel', () => {
    const { port } = pvpPort();
    const policy = new BotPolicy(port);

    policy.hear('duel');
    expect(policy.decide()).toEqual([]);
  });

  it('ne mange pas périodiquement pendant le duel', () => {
    const { port, calls } = pvpPort();
    const policy = new BotPolicy(port);

    policy.hear('duel');
    policy.feed();

    expect(calls.eats).toBe(0);
  });

  it('constate la fin du duel quand la cible disparaît', () => {
    const { port, setActive } = pvpPort();
    const policy = new BotPolicy(port);

    policy.hear('duel');
    setActive(false);
    const logs = policy.decide();

    expect(policy.hasGoal).toBe(false);
    expect(logs[0].text).toContain('terminé');
  });

  it('arrête le duel et recule quand la vie est basse', () => {
    const { port, calls, setHealth } = pvpPort();
    const policy = new BotPolicy(port, { random: () => 0.5 });

    policy.hear('duel');
    setHealth(4);
    const logs = policy.decide();

    expect(calls.stops).toBe(1);
    expect(policy.hasGoal).toBe(false);
    expect(logs.some((entry) => entry.text.includes('vie basse'))).toBe(true);
    expect(logs.some((entry) => entry.kind === 'chat')).toBe(true);
  });

  it('s’arrête sur ordre explicite', () => {
    const { port, calls } = pvpPort();
    const policy = new BotPolicy(port);

    policy.hear('duel');
    policy.hear('stop');

    expect(calls.stops).toBe(1);
    expect(policy.hasGoal).toBe(false);
  });
});

describe('politique stronghold', () => {
  it('annonce les coordonnées estimées et le lien Chunkbase', () => {
    const { port, calls } = pvpPort();
    const policy = new BotPolicy(port);

    const logs = policy.hear('cherche un stronghold');

    expect(logs[0].text).toContain('720');
    expect(logs[0].text).toContain('-320');
    const chat = logs.find((entry) => entry.kind === 'chat');
    expect(chat?.text).toContain('Chunkbase');
    expect(chat?.text).toContain('https://www.chunkbase.com/apps/stronghold-finder');
    expect(policy.hasGoal).toBe(false);
  });

  it('ouvre la carte complète de la seed', () => {
    const { port } = pvpPort();
    const policy = new BotPolicy(port);

    const logs = policy.hear('montre la carte du monde');

    expect(logs[0].text).toContain('carte complète');
    const chat = logs.find((entry) => entry.kind === 'chat');
    expect(chat?.text).toContain('https://www.chunkbase.com/apps/seed-map');
  });

  it('avoue quand la seed manque', () => {
    const { port } = pvpPort({ stronghold: false });
    const policy = new BotPolicy(port);

    const logs = policy.hear('stronghold');

    expect(logs[0].kind).toBe('error');
    expect(logs[0].text).toContain('seed');
    expect(logs.some((entry) => entry.text.includes('Pas de seed'))).toBe(true);
  });
});
