/**
 * Combat PvP Bedrock : cadence de clics, visée, strafe, saut critique, repli.
 *
 * Le contrôleur est testé sur un hôte factice, puis branché sur un vrai
 * `BedrockClient` sous-classé pour vérifier qu'il produit bien les paquets
 * `player_auth_input`, `animate` et `inventory_transaction`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BedrockClient } from '../src/bedrock/client';
import { CombatController, CombatHost, CombatTarget } from '../src/bedrock/combat';
import { Vec3 } from '../src/agent/types';

interface MoveCall {
  local: { x: number; z: number };
  flags: string[];
}

function target(overrides: Partial<CombatTarget> = {}): CombatTarget {
  return {
    id: 9n,
    kind: 'player',
    name: 'Alex',
    position: { x: 2, y: 64, z: 0 },
    ...overrides,
  };
}

function fakeHost(overrides: Partial<CombatHost> = {}) {
  const calls = {
    looks: [] as Vec3[],
    moves: [] as MoveCall[],
    attacks: [] as bigint[],
    eats: 0,
    weapons: 0,
    stops: 0,
  };
  const host: CombatHost = {
    position: { x: 0, y: 64, z: 0 },
    health: 20,
    nearestPlayer: () => target(),
    nearestHostile: () => null,
    entity: (id) => target({ id }),
    lookAt: (position) => calls.looks.push(position),
    move: (local, flags) => calls.moves.push({ local, flags: [...flags] }),
    attack: (id) => {
      calls.attacks.push(id);
      return true;
    },
    eat: () => {
      calls.eats += 1;
      return true;
    },
    stopMoving: () => {
      calls.stops += 1;
    },
    selectBestWeapon: () => {
      calls.weapons += 1;
      return true;
    },
    ...overrides,
  };
  return { host, calls };
}

describe('contrôleur de combat Bedrock', () => {
  it('frappe à la cadence demandée, sans cooldown', () => {
    let now = 0;
    const { host, calls } = fakeHost();
    const combat = new CombatController(host, { cps: 20, now: () => now, random: () => 0.5 });

    expect(combat.start()).toBe(true);
    for (now = 0; now <= 1000; now += 50) combat.tick();

    // 20 CPS sur une seconde, moins le premier tick réservé au saut critique.
    expect(calls.attacks.length).toBeGreaterThanOrEqual(18);
    expect(combat.stats.attacks).toBe(calls.attacks.length);
    expect(combat.stats.cps).toBe(20);
  });

  it('cible aussi un monstre hostile', () => {
    let now = 0;
    const mob = target({ id: 12n, kind: 'mob', name: 'zombie' });
    const { host, calls } = fakeHost({
      nearestPlayer: () => null,
      nearestHostile: () => mob,
    });
    const combat = new CombatController(host, {
      cps: 20,
      crit: false,
      now: () => now,
      random: () => 0.5,
    });

    expect(combat.start(undefined, 'mob')).toBe(true);
    combat.tick();

    expect(calls.attacks[0]).toBe(12n);
  });

  it('atteint 24 CPS malgré le tick de 20 Hz', () => {
    let now = 0;
    const { host, calls } = fakeHost();
    const combat = new CombatController(host, {
      cps: 24,
      crit: false,
      now: () => now,
      random: () => 0.5,
    });

    combat.start();
    for (now = 0; now <= 1000; now += 50) combat.tick();

    expect(calls.attacks.length).toBeGreaterThanOrEqual(22);
    expect(calls.attacks.length).toBeLessThanOrEqual(26);
  });

  it('vise la cible et alterne le strafe', () => {
    let now = 0;
    const { host, calls } = fakeHost();
    const combat = new CombatController(host, { cps: 16, now: () => now, random: () => 0.5 });

    combat.start();
    for (now = 0; now <= 1200; now += 50) combat.tick();

    expect(calls.looks.length).toBeGreaterThan(0);
    expect(calls.looks[0]).toEqual({ x: 2, y: 65.2, z: 0 });
    const sideways = new Set(
      calls.moves.filter((call) => call.local.x !== 0).map((call) => Math.sign(call.local.x))
    );
    expect(sideways).toEqual(new Set([-1, 1]));
  });

  it('saute pour un coup critique puis frappe pendant la chute', () => {
    let now = 0;
    const { host, calls } = fakeHost();
    const combat = new CombatController(host, { cps: 16, now: () => now, random: () => 0.5 });

    combat.start();
    combat.tick();
    expect(calls.moves.at(-1)?.flags).toContain('jumping');
    expect(calls.attacks).toHaveLength(0);

    now = 50;
    combat.tick();
    expect(calls.attacks.length).toBeGreaterThan(0);
    expect(calls.moves.at(-1)?.flags).not.toContain('sprinting');
  });

  it('s’approche en sprintant quand la cible est hors de portée', () => {
    const far = target({ position: { x: 12, y: 64, z: 0 } });
    const { host, calls } = fakeHost({
      nearestPlayer: () => far,
      entity: (id) => ({ ...far, id }),
    });
    const combat = new CombatController(host, { now: () => 0 });

    combat.start();
    combat.tick();

    expect(calls.moves.at(-1)?.local).toEqual({ x: 0, z: 1 });
    expect(calls.moves.at(-1)?.flags).toContain('sprinting');
    expect(calls.attacks).toHaveLength(0);
  });

  it('utilise le pas terrain quand la cible est loin', () => {
    const far = target({ position: { x: 12, y: 64, z: 0 } });
    const approaches: { position: Vec3; sprint: boolean }[] = [];
    const { host, calls } = fakeHost({
      nearestPlayer: () => far,
      entity: (id) => ({ ...far, id }),
      approach: (position, sprint) => approaches.push({ position, sprint }),
    });
    const combat = new CombatController(host, { cps: 16, now: () => 0, random: () => 0.5 });

    combat.start();
    combat.tick();

    expect(approaches).toHaveLength(1);
    expect(approaches[0].position).toEqual({ x: 12, y: 64, z: 0 });
    expect(approaches[0].sprint).toBe(true);
    expect(calls.moves).toHaveLength(0);
    expect(calls.attacks).toHaveLength(0);
  });

  it('recule et mange quand la vie est basse', () => {
    let now = 0;
    const { host, calls } = fakeHost({ health: 4 });
    const combat = new CombatController(host, { now: () => now, random: () => 0.5 });

    combat.start();
    const stats = combat.tick();

    expect(stats.retreating).toBe(true);
    expect(calls.moves.at(-1)?.local.z).toBe(-1);
    expect(calls.eats).toBe(1);
    expect(calls.attacks).toHaveLength(0);
  });

  it('reprend l’épée après la fin du repas, sans frapper avec la nourriture', () => {
    let now = 0;
    let health = 4;
    const { host, calls } = fakeHost();
    Object.defineProperty(host, 'health', { get: () => health });
    const combat = new CombatController(host, {
      crit: false,
      now: () => now,
      random: () => 0.5,
    });

    combat.start();
    combat.tick();
    expect(calls.eats).toBe(1);
    expect(calls.weapons).toBe(1);

    now = 1_000;
    combat.tick();
    expect(calls.attacks).toHaveLength(0);
    expect(calls.eats).toBe(1);
    expect(calls.moves.at(-1)?.flags).not.toContain('sprinting');

    now = 1_900;
    health = 20;
    combat.tick();
    expect(calls.weapons).toBe(2);
    expect(calls.attacks.length).toBeGreaterThan(0);
  });

  it('s’arrête proprement sans joueur à portée', () => {
    const { host } = fakeHost({ nearestPlayer: () => null });
    const combat = new CombatController(host);

    expect(combat.start()).toBe(false);
    expect(combat.active).toBe(false);
  });

  it('abandonne quand la cible disparaît', () => {
    let present = true;
    const { host } = fakeHost({
      entity: () => (present ? target() : null),
      nearestPlayer: () => (present ? target() : null),
    });
    const combat = new CombatController(host, { now: () => 0 });

    combat.start();
    combat.tick();
    present = false;
    combat.tick();

    expect(combat.active).toBe(false);
  });

  it('plafonne le CPS à une valeur raisonnable pour un serveur', () => {
    const { host } = fakeHost();
    expect(new CombatController(host, { cps: 99 }).stats.cps).toBe(24);
    expect(new CombatController(host, { cps: 0 }).stats.cps).toBe(1);
  });

  it('lève le bouclier au coup reçu, puis le baisse pour frapper', () => {
    let now = 0;
    let health = 20;
    const shields: boolean[] = [];
    const { host, calls } = fakeHost({
      useShield: (active) => {
        shields.push(active);
        return true;
      },
    });
    Object.defineProperty(host, 'health', { get: () => health });
    const combat = new CombatController(host, { crit: false, now: () => now, random: () => 0.5 });

    combat.start();
    combat.tick();
    expect(shields).toHaveLength(0);

    health = 16;
    now = 50;
    calls.attacks.length = 0;
    const shielded = combat.tick();
    expect(shielded.shielded).toBe(true);
    expect(shields.at(-1)).toBe(true);
    expect(calls.attacks).toHaveLength(0);

    now = 500;
    health = 16;
    combat.tick();
    expect(shields.at(-1)).toBe(false);
    expect(calls.attacks.length).toBeGreaterThan(0);
  });

  it('tire à l’arc à distance et reprend l’épée après la flèche', () => {
    let now = 0;
    const far = target({ position: { x: 18, y: 64, z: 0 } });
    const shots: Vec3[] = [];
    const { host, calls } = fakeHost({
      nearestPlayer: () => far,
      entity: (id) => ({ ...far, id }),
      hasBow: () => true,
      shoot: (position) => {
        shots.push(position);
        return true;
      },
    });
    const combat = new CombatController(host, { crit: false, now: () => now, random: () => 0.5 });

    combat.start();
    const first = combat.tick();
    expect(shots).toHaveLength(1);
    expect(first.shooting).toBe(true);
    expect(calls.attacks).toHaveLength(0);

    now = 500;
    combat.tick();
    expect(shots).toHaveLength(1);
    expect(calls.attacks).toHaveLength(0);

    now = 950;
    combat.tick();
    expect(shots).toHaveLength(1);
    // Une sélection au démarrage, une seconde quand l'arc est relâché.
    expect(calls.weapons).toBe(2);
    expect(calls.attacks).toHaveLength(0);
  });

  it('boit une potion avant de manger quand la vie est basse', () => {
    let now = 0;
    const { host, calls } = fakeHost({ health: 4, drinkPotion: () => true });
    const combat = new CombatController(host, { now: () => now, random: () => 0.5 });

    combat.start();
    const stats = combat.tick();
    expect(stats.potions).toBe(1);
    expect(calls.eats).toBe(0);
    expect(calls.moves.at(-1)?.flags).not.toContain('sprinting');

    now = 1_850;
    combat.tick();
    expect(calls.weapons).toBeGreaterThan(0);
  });
});

class SpyClient extends BedrockClient {
  sent: Array<{ name: string; params: Record<string, any> }> = [];

  protected override send(name: string, params: Record<string, any>): void {
    this.sent.push({ name, params });
  }
}

describe('client Bedrock : duel PvP', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('envoie des attaques à haut CPS avec l’arme de la barre rapide', () => {
    vi.useFakeTimers();
    const client = new SpyClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 0, y: 64, z: 0 };
    client.world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:stone_sword', runtime_id: 300 },
        { name: 'minecraft:diamond_sword', runtime_id: 301 },
      ],
    });
    client.world.apply('inventory_content', {
      input: [{ network_id: 300, count: 1 }, { network_id: 301, count: 1 }],
    });
    client.world.apply('add_player', {
      runtime_id: 9n,
      username: 'Alex',
      position: { x: 2, y: 64, z: 0 },
    });

    expect(client.startPvp(20)).toBe(true);
    vi.advanceTimersByTime(1_000);

    const attacks = client.sent.filter(
      (packet) =>
        packet.name === 'inventory_transaction' &&
        packet.params.transaction?.transaction_type === 'item_use_on_entity'
    );
    expect(attacks.length).toBeGreaterThanOrEqual(15);
    expect(client.sent.some((packet) => packet.name === 'player_hotbar' && packet.params.selected_slot === 1)).toBe(true);
    expect(client.sent.some((packet) => packet.name === 'animate')).toBe(true);

    client.stopPvp();
    expect(client.pvpActive).toBe(false);
  });

  it('envoie le bouclier, la potion et la flèche avec les bons objets', () => {
    vi.useFakeTimers();
    const client = new SpyClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 0, y: 64, z: 0 };
    client.world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:shield', runtime_id: 501 },
        { name: 'minecraft:potion', runtime_id: 502 },
        { name: 'minecraft:bow', runtime_id: 500 },
      ],
    });
    client.world.apply('inventory_content', {
      input: [
        { network_id: 501, count: 1 },
        { network_id: 502, count: 1 },
        { network_id: 500, count: 1 },
      ],
    });

    expect(client.useShield(true)).toBe(true);
    expect(client.shieldActive).toBe(true);
    expect(
      client.sent.some(
        (packet) =>
          packet.name === 'player_auth_input' && packet.params.input_data?.start_using_item === true
      )
    ).toBe(true);

    expect(client.drinkPotion()).toBe(true);
    expect(client.shoot({ x: 12, y: 64, z: 0 })).toBe(true);
    expect(client.bowDrawing).toBe(true);

    vi.advanceTimersByTime(900);
    (client as unknown as { step: () => void }).step();

    const uses = client.sent.filter(
      (packet) =>
        packet.name === 'inventory_transaction' &&
        packet.params.transaction?.transaction_type === 'item_use'
    );
    expect(uses.map((packet) => packet.params.transaction.transaction_data.hotbar_slot)).toEqual([0, 1, 2]);
    const release = client.sent.find(
      (packet) =>
        packet.name === 'inventory_transaction' &&
        packet.params.transaction?.transaction_type === 'item_release'
    );
    expect(release?.params.transaction.transaction_data.hotbar_slot).toBe(2);
    expect(client.bowDrawing).toBe(false);
  });

  it('lève un bouclier rangé dans la main secondaire', () => {
    const client = new SpyClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 0, y: 64, z: 0 };
    client.world.apply('item_registry', {
      itemstates: [{ name: 'minecraft:shield', runtime_id: 501 }],
    });
    client.world.apply('inventory_slot', {
      slot: 40,
      item: { network_id: 501, count: 1 },
    });

    expect(client.useShield(true)).toBe(true);
    const use = client.sent.find(
      (packet) =>
        packet.name === 'inventory_transaction' &&
        packet.params.transaction?.transaction_type === 'item_use'
    );
    expect(use?.params.transaction.transaction_data.hotbar_slot).toBe(40);
    expect(use?.params.transaction.transaction_data.hand).toBe('off_hand');
  });
});
