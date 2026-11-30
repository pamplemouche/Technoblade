/** Version par défaut (web, tests) : pas de socket brut dans un navigateur. */

import type { Transport } from "../mc/client";
import type { TcpOptions } from "./tcpTransportCore";

export type { TcpOptions } from "./tcpTransportCore";

export function openTcpTransport(_options: TcpOptions): Promise<Transport> {
  return Promise.reject(
    new Error("le socket brut n'existe pas ici : utilisez l'application iOS ou Android")
  );
}
