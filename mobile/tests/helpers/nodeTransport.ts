/** Socket Node pour les tests : même contrat `Transport` que l'appareil. */

import { connect } from "node:net";
import type { Transport } from "../../src/mc/client";

export function openNodeTransport(host: string, port: number): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const dataHandlers: ((bytes: Uint8Array) => void)[] = [];
    const closeHandlers: ((error?: Error) => void)[] = [];

    socket.once("connect", () => {
      resolve({
        write: (bytes: Uint8Array) => socket.write(bytes),
        close: () => socket.destroy(),
        onData: (handler) => dataHandlers.push(handler),
        onClose: (handler) => closeHandlers.push(handler)
      });
    });
    socket.on("data", (chunk: Buffer) => {
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      for (const handler of dataHandlers) handler(bytes);
    });
    socket.on("error", (error) => {
      reject(error);
      for (const handler of closeHandlers) handler(error);
    });
    socket.on("close", () => {
      for (const handler of closeHandlers) handler();
    });
  });
}
