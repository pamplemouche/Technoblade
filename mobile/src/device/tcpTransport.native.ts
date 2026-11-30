/** Version iOS/Android : socket TCP natif, résolu par Metro (`.native.ts`). */

import TcpSocket from "react-native-tcp-socket";
import type { Transport } from "../mc/client";
import { openTransport, TcpOptions } from "./tcpTransportCore";

export type { TcpOptions } from "./tcpTransportCore";

export function openTcpTransport(options: TcpOptions): Promise<Transport> {
  return openTransport(
    (host, port, onConnect) =>
      TcpSocket.createConnection({ host, port, tls: false }, onConnect) as never,
    options
  );
}
