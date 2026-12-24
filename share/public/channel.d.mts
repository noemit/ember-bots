export function channel(
  socket: WebSocket, secret: string, host: boolean,
  receive: (packet: { name?: unknown; text?: unknown; code?: unknown }) => Promise<void>
): (value: object) => void;
