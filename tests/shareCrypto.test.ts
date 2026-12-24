import { describe, expect, test } from 'bun:test';
import {
  decryptBytes,
  decryptJson,
  deriveGuestSessionKey,
  deriveJoinCodeMaterial,
  deriveJoinKey,
  encryptBytes,
  encryptJson,
  generateHostSecret,
  generateNonce,
  generateRoomKey,
  generateShareId,
  isEncryptedEnvelope,
  isValidRoomKey,
  isValidShareId,
  joinRelayChunks,
  splitIntoRelayChunks,
} from '../electron/shareCrypto';

describe('shareCrypto E2EE & relay chunking', () => {
  test('generates valid share identifiers and 32-byte room keys', () => {
    const shareId = generateShareId();
    const roomKey = generateRoomKey();
    const hostSecret = generateHostSecret();
    expect(isValidShareId(shareId)).toBe(true);
    expect(isValidRoomKey(roomKey)).toBe(true);
    expect(hostSecret.length).toBeGreaterThanOrEqual(40);
    expect(isValidShareId('../bad')).toBe(false);
    expect(isValidRoomKey('too-short')).toBe(false);
  });

  test('round-trips join handshake and per-guest session envelopes with AAD & replay checks', async () => {
    const shareId = generateShareId();
    const roomKey = generateRoomKey();
    const guestId = 'guest-1';
    const guestNonce = generateNonce();
    const hostNonce = generateNonce();

    const joinKey = await deriveJoinKey(roomKey, shareId);
    const joinEnvelope = await encryptJson({
      key: joinKey,
      shareId,
      guestId: 'joining',
      dir: 'join-req',
      seq: 0,
      route: 'POST /join',
      value: { displayName: 'Alex', guestNonce },
    });
    expect(isEncryptedEnvelope(joinEnvelope)).toBe(true);

    const decodedJoin = await decryptJson<{ displayName: string; guestNonce: string }>({
      key: joinKey,
      shareId,
      guestId: 'joining',
      expectedDir: 'join-req',
      route: 'POST /join',
      envelope: joinEnvelope,
    });
    expect(decodedJoin.value).toEqual({ displayName: 'Alex', guestNonce });

    // Derive per-guest session key with optional join code mixed in.
    const codeA = await deriveJoinCodeMaterial('abc-123', shareId);
    const codeB = await deriveJoinCodeMaterial('  ABC-123 ', shareId);
    const guestKey = await deriveGuestSessionKey({
      roomKey,
      shareId,
      guestId,
      guestNonce,
      hostNonce,
      joinCodeMaterial: codeA,
    });
    const hostKey = await deriveGuestSessionKey({
      roomKey,
      shareId,
      guestId,
      guestNonce,
      hostNonce,
      joinCodeMaterial: codeB,
    });

    const promptEnvelope = await encryptJson({
      key: guestKey,
      shareId,
      guestId,
      dir: 'c2h',
      seq: 1,
      route: 'POST /api/messages',
      value: { text: 'Take a screenshot of localhost:5173' },
    });
    const decrypted = await decryptJson<{ text: string }>({
      key: hostKey,
      shareId,
      guestId,
      expectedDir: 'c2h',
      route: 'POST /api/messages',
      envelope: promptEnvelope,
      minSeq: 1,
    });
    expect(decrypted.seq).toBe(1);
    expect(decrypted.value.text).toBe('Take a screenshot of localhost:5173');

    // Wrong route AAD must fail decryption.
    await expect(
      decryptJson({
        key: hostKey,
        shareId,
        guestId,
        expectedDir: 'c2h',
        route: 'POST /api/questions/1/reply',
        envelope: promptEnvelope,
        minSeq: 1,
      })
    ).rejects.toThrow();

    // Wrong direction must fail.
    await expect(
      decryptJson({
        key: hostKey,
        shareId,
        guestId,
        expectedDir: 'h2c',
        route: 'POST /api/messages',
        envelope: promptEnvelope,
        minSeq: 1,
      })
    ).rejects.toThrow();

    // Replay below minSeq must fail.
    await expect(
      decryptJson({
        key: hostKey,
        shareId,
        guestId,
        expectedDir: 'c2h',
        route: 'POST /api/messages',
        envelope: promptEnvelope,
        minSeq: 2,
      })
    ).rejects.toThrow(/Replayed/);

    // Wrong join code cannot decrypt.
    const wrongCodeKey = await deriveGuestSessionKey({
      roomKey,
      shareId,
      guestId,
      guestNonce,
      hostNonce,
      joinCodeMaterial: await deriveJoinCodeMaterial('WRONG-0', shareId),
    });
    await expect(
      decryptJson({
        key: wrongCodeKey,
        shareId,
        guestId,
        expectedDir: 'c2h',
        route: 'POST /api/messages',
        envelope: promptEnvelope,
        minSeq: 1,
      })
    ).rejects.toThrow();
  });

  test('encrypts binary screenshots and chunks cleanly under 512 KiB', async () => {
    const shareId = generateShareId();
    const roomKey = generateRoomKey();
    const key = await deriveGuestSessionKey({
      roomKey,
      shareId,
      guestId: 'guest-bin',
      guestNonce: generateNonce(),
      hostNonce: generateNonce(),
    });
    const image = new Uint8Array(1_200_000);
    for (let i = 0; i < image.length; i += 1) image[i] = i & 0xff;

    const env = await encryptBytes({
      key,
      shareId,
      guestId: 'guest-bin',
      dir: 'h2c',
      seq: 5,
      route: 'GET /api/images/e4/0',
      plaintext: image,
    });
    const encoded = new TextEncoder().encode(JSON.stringify(env));
    const chunks = splitIntoRelayChunks(encoded, 512 * 1024);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const rejoined = joinRelayChunks(chunks, 4 * 1024 * 1024);
    const parsed = JSON.parse(new TextDecoder().decode(rejoined));
    const decrypted = await decryptBytes({
      key,
      shareId,
      guestId: 'guest-bin',
      expectedDir: 'h2c',
      route: 'GET /api/images/e4/0',
      envelope: parsed,
      minSeq: 5,
    });
    expect(decrypted.plaintext.byteLength).toBe(image.byteLength);
    expect(decrypted.plaintext[999_999]).toBe(999_999 & 0xff);
    expect(() => joinRelayChunks(chunks, 100)).toThrow(/exceeds maximum/);
  });
});
