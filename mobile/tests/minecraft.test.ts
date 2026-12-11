/**
 * Bout en bout : le client TypeScript (celui qui tourne dans l'application)
 * parle à un vrai serveur Minecraft (le simulateur du dépôt), sans serveur
 * intermédiaire ni compte Microsoft.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMind } from "../src/brain";
import { BotAgent } from "../src/mc/agent";
import { JavaClient } from "../src/mc/client";
import { V1_21_1 } from "../src/mc/protocol";
import { openNodeTransport } from "./helpers/nodeTransport";

const SERVER = resolve(__dirname, "fixtures/fake_minecraft_server.py");
let server: ChildProcessWithoutNullStreams | null = null;
let output = "";

function startServer(port: number, seconds: number): Promise<string> {
  output = "";
  server = spawn("python3", ["-u", SERVER, "--port", String(port), "--seconds", String(seconds)]);
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk: string) => {
    output += chunk;
  });
  server.stderr.on("data", (chunk: string) => {
    output += chunk;
  });
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (output.includes("Faux serveur Minecraft")) {
        clearInterval(timer);
        resolvePromise(output);
      } else if (Date.now() - started > 10_000) {
        clearInterval(timer);
        reject(new Error(`le serveur de test ne démarre pas :\n${output}`));
      }
    }, 50);
  });
}

function waitForServerExit(): Promise<{ output: string; code: number | null }> {
  return new Promise((resolvePromise) => {
    const instance = server;
    if (!instance) {
      resolvePromise({ output, code: null });
      return;
    }
    if (instance.exitCode !== null) {
      resolvePromise({ output, code: instance.exitCode });
      return;
    }
    instance.on("exit", (code) => resolvePromise({ output, code }));
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

afterEach(() => {
  server?.kill();
  server = null;
});

describe("client Minecraft embarqué", () => {
  it("se connecte en hors-ligne, parle et mine", async () => {
    const port = 25611;
    await startServer(port, 10);

    const client = new JavaClient({ host: "127.0.0.1", port, username: "TechnoMobile", profile: V1_21_1 });
    const phases: string[] = [];
    client.onEvent((event) => {
      if (event.type === "phase") phases.push(event.phase);
    });

    await client.connect(await openNodeTransport("127.0.0.1", port));
    expect(client.isJoined).toBe(true);
    expect(phases).toContain("configuration");
    expect(client.currentPhase).toBe("play");

    client.chat("Salut depuis le téléphone.");
    for (let index = 0; index < 3; index += 1) {
      client.dig({ x: 8, y: 63 - index, z: 8 }, 2);
    }
    await sleep(1_500);
    client.disconnect();

    const finished = await waitForServerExit();
    expect(finished.code).toBe(0);
    expect(finished.output).toContain("chat : Salut depuis le téléphone.");
    expect(finished.output).toMatch(/blocs minés\s+: 3/);
  });

  it("joue tout seul : l'agent décide, parle et mine sans intervention", async () => {
    const port = 25612;
    await startServer(port, 12);

    const client = new JavaClient({ host: "127.0.0.1", port, username: "TechnoMobile", profile: V1_21_1 });
    const journal: string[] = [];
    const agent = new BotAgent({
      client,
      mind: getMind(),
      tickMs: 200,
      mineEveryMs: 300,
      roamEveryMs: 400,
      speakEveryMs: 500,
      onLog: (entry) => journal.push(`${entry.kind}: ${entry.text}`)
    });

    await client.connect(await openNodeTransport("127.0.0.1", port));
    agent.start();
    await sleep(2_500);
    agent.stop();
    client.disconnect();

    const finished = await waitForServerExit();
    expect(journal.some((line) => line.startsWith("action: mine"))).toBe(true);
    expect(journal.some((line) => line.startsWith("chat: "))).toBe(true);
    expect(finished.output).toMatch(/blocs minés\s+: [1-9]/);
    expect(finished.output).toMatch(/messages de chat\s+: [1-9]/);
  });
});
