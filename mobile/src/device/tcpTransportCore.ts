/** Cœur de l'adaptateur TCP : la même logique pour l'appareil et le web. */

import type { Transport } from "../mc/client";

export interface ConnectionLike {
  write(data: Uint8Array): void;
  destroy(): void;
  on(event: "data" | "error" | "close", handler: (payload?: unknown) => void): void;
}

export type Connector = (host: string, port: number, onConnect: () => void) => ConnectionLike;

export interface TcpOptions {
  host: string;
  port: number;
  timeoutMs?: number;
}

export function openTransport(
  connector: Connector,
  { host, port, timeoutMs = 15_000 }: TcpOptions
): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const dataHandlers: ((bytes: Uint8Array) => void)[] = [];
    const closeHandlers: ((error?: Error) => void)[] = [];
    let settled = false;

    const socket = connector(host, port, () => {
      settled = true;
      clearTimeout(timer);
      resolve({
        write: (bytes: Uint8Array) => socket.write(bytes),
        close: () => socket.destroy(),
        onData: (handler) => dataHandlers.push(handler),
        onClose: (handler) => closeHandlers.push(handler)
      });
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`connexion à ${host}:${port} expirée`));
    }, timeoutMs);

    socket.on("data", (chunk) => {
      const bytes =
        chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBufferLike as ArrayBuffer);
      for (const handler of dataHandlers) handler(bytes);
    });
    socket.on("error", (error) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(failure);
      }
      for (const handler of closeHandlers) handler(failure);
    });
    socket.on("close", () => {
      for (const handler of closeHandlers) handler();
    });
  });
}
