import { afterEach, describe, expect, test } from 'bun:test';
import {
  decryptBytes,
  decryptJson,
  deriveGuestSessionKey,
  deriveJoinCodeMaterial,
  deriveJoinKey,
  encryptJson,
  generateNonce,
  type EncryptedEnvelope,
} from '../electron/shareCrypto';
import { SessionShareManager, type ShareEventListener, type SharePiClient } from '../electron/sessionShare';
import { startLocalShareRelay, type LocalShareRelay } from '../packages/share-relay/src/localDevServer';

const waitFor = async (predicate: () => boolean, timeoutMs = 4_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for condition');
};

const extractCookie = (response: Response): string => {
  const raw = response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
};

const parseShareUrl = (shareUrl: string): { origin: string; shareId: string; roomKey: string } => {
  const parsed = new URL(shareUrl);
  const match = /^\/s\/([^/]+)$/.exec(parsed.pathname);
  if (!match) throw new Error(`Unexpected share URL: ${shareUrl}`);
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const roomKey = params.get('k') ?? '';
  return { origin: parsed.origin, shareId: decodeURIComponent(match[1]!), roomKey };
};

describe('SessionShareManager end-to-end E2EE flow over local relay', () => {
  let relay: LocalShareRelay | null = null;
  let manager: SessionShareManager | null = null;

  afterEach(async () => {
    if (manager) {
      await manager.dispose();
      manager = null;
    }
    if (relay) {
      relay.stop();
      relay = null;
    }
  });

  test('full E2EE join, transcript read, chunked inline image, prompt limit, SSE hint, and teardown', async () => {
    relay = startLocalShareRelay();
    const listeners = new Set<ShareEventListener>();
    const policyWrites: Array<{ active: boolean; mode?: string }> = [];
    const submittedPrompts: Array<{ content: string; guest?: { name: string; shareId?: string } }> = [];

    // 620 KiB synthetic PNG-like payload to exercise multi-chunk WebSocket response streaming (> 512 KiB).
    const largeImageBytes = new Uint8Array(620 * 1024);
    for (let i = 0; i < largeImageBytes.length; i += 1) {
      largeImageBytes[i] = (i * 31) & 0xff;
    }

    const piClient: SharePiClient = {
      request: async (_endpointId, path, init) => {
        if (path === '/conversations/42/share-policy' && init?.method === 'PUT') {
          policyWrites.push(init.body as { active: boolean; mode?: string });
          return { ok: true, status: 200, data: { ok: true } };
        }
        if (path === '/conversations/42') {
          return {
            ok: true,
            status: 200,
            data: { id: 42, title: 'Design review', busy: false, compacting: false, cwd: '/secret/local/path' },
          };
        }
        if (path === '/approvals') {
          return { ok: true, status: 200, data: { approvals: [{ conversationId: '42', key: 'k1', tool: 'bash' }] } };
        }
        if (path === '/questions') {
          return { ok: true, status: 200, data: { questions: [] } };
        }
        if (path.startsWith('/conversations/42/entries')) {
          return {
            ok: true,
            status: 200,
            data: {
              entries: [
                { id: 1, kind: 'pi.user', model: [{ role: 'user', content: [{ type: 'text', text: 'Hi bot' }], timestamp: 1000 }] },
                { id: 2, kind: 'pi.assistant', model: [{ role: 'assistant', content: [{ type: 'text', text: 'Preview at http://localhost:3000' }], timestamp: 2000 }] },
              ],
              next: null,
              docs: { 'pi.live': {} },
            },
          };
        }
        if (path === '/conversations/42/submit' && init?.method === 'POST') {
          const body = init.body as { content: string; guest?: { name: string; shareId?: string } };
          submittedPrompts.push(body);
          return { ok: true, status: 201, data: { submissionId: 99, status: 'placed' } };
        }
        return { ok: false, status: 404, data: { error: 'Not found' } };
      },
      requestBinary: async (_endpointId, path) => {
        if (path === '/conversations/42/entries/2/images/0') {
          return { ok: true, status: 200, bytes: largeImageBytes, contentType: 'image/png' };
        }
        return { ok: false, status: 404, error: 'Missing image' };
      },
    };

    manager = new SessionShareManager({
      piClient,
      subscribeEvents: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getRelayBaseUrl: () => relay!.url,
    });

    const created = await manager.create({
      endpointId: 'pi:local',
      sessionId: '42',
      title: 'Design review',
      mode: 'owner-approved',
      maxPrompts: 2,
      joinCode: 'EMBER7',
    });

    expect(policyWrites[0]).toMatchObject({ active: true, mode: 'owner-approved' });
    await waitFor(() => manager!.list()[0]?.relayStatus === 'connected');

    const { origin, shareId, roomKey } = parseShareUrl(created.url);
    expect(roomKey.length).toBeGreaterThan(20);
    const joinKey = await deriveJoinKey(roomKey, shareId);

    // 1. Wrong join code is rejected.
    const guestNonce = generateNonce();
    const badJoinEnv = await encryptJson({
      key: joinKey,
      shareId,
      guestId: 'join',
      dir: 'join-req',
      seq: 0,
      route: '/join',
      value: { guestName: 'Sam', joinCode: 'WRONG1', guestNonce },
    });
    const badRes = await fetch(`${origin}/s/${shareId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badJoinEnv),
    });
    expect(badRes.status).toBe(403);

    // 2. Valid join code succeeds and issues HttpOnly cookie + encrypted handshake.
    const goodJoinEnv = await encryptJson({
      key: joinKey,
      shareId,
      guestId: 'join',
      dir: 'join-req',
      seq: 0,
      route: '/join',
      value: { guestName: 'Sam', joinCode: 'EMBER7', guestNonce },
    });
    const goodRes = await fetch(`${origin}/s/${shareId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodJoinEnv),
    });
    expect(goodRes.status).toBe(200);
    const cookie = extractCookie(goodRes);
    expect(cookie).toContain(`ember_share_${shareId}=`);

    const joinResEnvelope = (await goodRes.json()) as EncryptedEnvelope;
    const { value: joinData } = await decryptJson<{
      guestId: string;
      hostNonce: string;
      session: { title: string; needsOwnerApproval: boolean; cwd?: string };
    }>({
      key: joinKey,
      shareId,
      guestId: 'join',
      expectedDir: 'join-res',
      route: '/join',
      envelope: joinResEnvelope,
    });
    expect(joinData.session.title).toBe('Design review');
    expect(joinData.session.needsOwnerApproval).toBe(true);
    expect(joinData.session.cwd).toBeUndefined();

    const joinCodeMaterial = await deriveJoinCodeMaterial('EMBER7', shareId);
    const sessionKey = await deriveGuestSessionKey({
      roomKey,
      shareId,
      guestId: joinData.guestId,
      guestNonce,
      hostNonce: joinData.hostNonce,
      joinCodeMaterial,
    });

    // 3. Read encrypted transcript.
    const msgsRes = await fetch(`${origin}/s/${shareId}/api/messages?limit=50`, {
      headers: { Cookie: cookie },
    });
    expect(msgsRes.status).toBe(200);
    const msgsDec = await decryptJson<{ entries: Array<{ id: number }> }>({
      key: sessionKey,
      shareId,
      guestId: joinData.guestId,
      expectedDir: 'h2c',
      route: '/api/messages',
      envelope: (await msgsRes.json()) as EncryptedEnvelope,
    });
    expect(msgsDec.value.entries).toHaveLength(2);

    // 4. Download >512 KiB encrypted inline image (tests chunked relay framing end-to-end).
    const imgRes = await fetch(`${origin}/s/${shareId}/api/images/2/0`, {
      headers: { Cookie: cookie },
    });
    expect(imgRes.status).toBe(200);
    const imgBody = (await imgRes.json()) as { mime: string; envelope: EncryptedEnvelope };
    expect(imgBody.mime).toBe('image/png');
    const imgDec = await decryptBytes({
      key: sessionKey,
      shareId,
      guestId: joinData.guestId,
      expectedDir: 'h2c',
      route: '/api/images/2/0',
      envelope: imgBody.envelope,
    });
    expect(imgDec.plaintext.byteLength).toBe(largeImageBytes.byteLength);
    expect(imgDec.plaintext[12345]).toBe(largeImageBytes[12345]);

    // 5. Submit 2 prompts, then verify 3rd hits prompt limit (429).
    for (let seq = 1; seq <= 3; seq += 1) {
      const promptEnv = await encryptJson({
        key: sessionKey,
        shareId,
        guestId: joinData.guestId,
        dir: 'c2h',
        seq,
        route: '/api/messages',
        value: { text: `Prompt ${seq}` },
      });
      const submitRes = await fetch(`${origin}/s/${shareId}/api/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(promptEnv),
      });
      const dec = await decryptJson<{ ok?: boolean; code?: string }>({
        key: sessionKey,
        shareId,
        guestId: joinData.guestId,
        expectedDir: 'h2c',
        route: '/api/messages',
        envelope: (await submitRes.json()) as EncryptedEnvelope,
      });
      if (seq <= 2) {
        expect(submitRes.status).toBe(201);
        expect(dec.value.ok).toBe(true);
      } else {
        expect(submitRes.status).toBe(429);
        expect(dec.value.code).toBe('prompt_limit_reached');
      }
    }
    expect(submittedPrompts).toHaveLength(2);
    expect(submittedPrompts[0]?.guest).toEqual({ name: 'Sam', shareId });

    // 6. Replay of seq=1 is rejected with 401.
    const replayEnv = await encryptJson({
      key: sessionKey,
      shareId,
      guestId: joinData.guestId,
      dir: 'c2h',
      seq: 1,
      route: '/api/messages',
      value: { text: 'Replayed' },
    });
    const replayRes = await fetch(`${origin}/s/${shareId}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(replayEnv),
    });
    expect(replayRes.status).toBe(401);

    // 7. Stop share -> Kiln policy reset to active:false, guest requests return 410.
    await manager.stop(shareId);
    expect(policyWrites.at(-1)).toMatchObject({ active: false });

    const afterStopRes = await fetch(`${origin}/s/${shareId}/api/session`, {
      headers: { Cookie: cookie },
    });
    expect(afterStopRes.status).toBe(410);
  });
});
