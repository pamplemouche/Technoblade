import { afterEach, describe, expect, it } from 'vitest';
import { BedrockClient, MoveState } from '../src/bedrock/client';

class LoopClient extends BedrockClient {
  sent: Array<{ name: string; params: Record<string, any> }> = [];
  moves: MoveState[] = [];

  protected override send(name: string, params: Record<string, any>): void {
    this.sent.push({ name, params });
  }

  tick(): void {
    (this as unknown as { step: () => void }).step();
  }

  feed(name: string, params: Record<string, any>): void {
    (this as unknown as { dispatchPacket: (packet: { name: string; params: Record<string, any> }) => void }).dispatchPacket({
      name,
      params,
    });
  }
}

const clients: LoopClient[] = [];

afterEach(() => {
  clients.splice(0).forEach((client) => client.stopMoving());
});

function movingClient(): LoopClient {
  const client = new LoopClient();
  clients.push(client);
  client.status = 'playing';
  client.world.selfId = 1n;
  client.world.position = { x: 0.5, y: 64, z: 0.5 };
  (client as any).codec = { modernInput: true };
  client.onMove = (state) => client.moves.push(state);
  return client;
}

describe('boucle PlayerAuthInput 0x90', () => {
  it('envoie un paquet par tick avec un tick incrémental et une marche standard', () => {
    const client = movingClient();
    expect(client.moveTo({ x: 5, y: 64, z: 0.5 })).toBe(true);

    for (let index = 0; index < 10; index += 1) client.tick();

    const inputs = client.sent.filter((packet) => packet.name === 'player_auth_input');
    expect(inputs).toHaveLength(10);
    expect(inputs[0].params.tick).toBe(1n);
    expect(inputs[9].params.tick).toBe(10n);
    expect(inputs[0].params.input_data).toContain('handled_teleport');
    expect(inputs[0].params.input_data).not.toContain('sprinting');
    expect(inputs[0].params.move_vector).toEqual({ x: 0, z: 1 });
    expect(client.world.position.x).toBeGreaterThan(1.5);
    expect(client.moves).toHaveLength(10);
    expect(client.moves.at(-1)?.position.x).toBeCloseTo(client.world.position.x);
  });

  it('remplace la prédiction par la position serveur de correction', () => {
    const client = movingClient();
    client.world.position = { x: 99, y: 40, z: 99 };

    client.feed('correct_player_move_prediction', {
      prediction_type: 'player',
      position: { x: 4, y: 65, z: -2 },
      delta: { x: -1, y: 0, z: 0 },
      rotation: { x: 12, y: -45 },
      on_ground: true,
      tick: 7n,
    });

    expect(client.world.position).toEqual({ x: 4, y: 65, z: -2 });
    expect(client.world.yaw).toBe(-45);
    expect(client.world.pitch).toBe(12);
    expect(client.moves.at(-1)).toEqual({
      position: { x: 4, y: 65, z: -2 },
      yaw: -45,
      pitch: 12,
    });
  });
});
