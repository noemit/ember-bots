// The fragment stays on the two clients. Authenticate direction and order
// as well as content; dropped, reflected or repeated packets end the share.
export function channel(socket, secret, host, receive) {
  const encode = new TextEncoder();
  const raw = Uint8Array.from(secret.match(/../g), byte => parseInt(byte, 16));
  const key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const params = (iv, direction, seq) => ({
    name: "AES-GCM", iv, additionalData: encode.encode(`${direction}:${seq}`),
  });
  let sent = 0, seen = 0, pending = 0;
  let input = Promise.resolve(), output = Promise.resolve();
  const fail = () => socket.close(4000);
  socket.binaryType = "arraybuffer";
  socket.onmessage = ({data}) => {
    if (++pending > 12 || !(data instanceof ArrayBuffer) || data.byteLength > (host ? 20000 : 300000)) return fail();
    input = input.then(async () => {
      const clear = await crypto.subtle.decrypt(params(data.slice(0, 12), !host, seen++), await key, data.slice(12));
      await receive(JSON.parse(new TextDecoder().decode(clear)));
      pending--;
    }).catch(fail);
  };
  return value => {
    output = output.then(async () => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = await crypto.subtle.encrypt(params(iv, host, sent++), await key, encode.encode(JSON.stringify(value)));
      const frame = new Uint8Array(12 + payload.byteLength);
      frame.set(iv);
      frame.set(new Uint8Array(payload), 12);
      if (socket.bufferedAmount > 500000) return fail();
      if (socket.readyState === 1) socket.send(frame);
    }).catch(fail);
  };
}
