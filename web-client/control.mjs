const enc = new TextEncoder();
const base64 = bytes => {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text);
};
export const challenge = () => base64(crypto.getRandomValues(new Uint8Array(24)));
export async function route(secret) {
  if (!/^[\w-]{43}$/.test(secret)) throw Error();
  return base64(await crypto.subtle.digest("SHA-256", enc.encode("rc-route-v1:" + secret)));
}

export async function channel(secret, hostNonce, clientNonce, host) {
  if (![hostNonce,clientNonce].every(v => typeof v === "string" && /^[A-Za-z0-9+/]{32}$/.test(v))) throw Error();
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("rc-admin-v1:" + secret + hostNonce + clientNonce));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt","decrypt"]);
  let sent = 0, received = 0;
  function params(direction, seq) {
    const iv = new DataView(new ArrayBuffer(12));
    iv.setUint32(0, Number(direction));
    iv.setBigUint64(4, BigInt(seq));
    return { name:"AES-GCM", iv };
  }
  return {
    async encode(data) {
      return base64(await crypto.subtle.encrypt(params(host, ++sent), key, enc.encode(JSON.stringify(data))));
    },
    async decode(text) {
      const plain = await crypto.subtle.decrypt(params(!host, ++received), key,
        Uint8Array.from(atob(text), c => c.charCodeAt(0)));
      return JSON.parse(new TextDecoder().decode(plain));
    },
  };
}
