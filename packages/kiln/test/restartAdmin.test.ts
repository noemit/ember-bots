import { describe, expect, test } from 'bun:test';
import { generateServiceConfig } from '../../../cli/ember';
import { handleAdminRoutes } from '../src/server/routes/admin';
import type { RouteContext } from '../src/server/types';

describe('remote Kiln update & restart reliability', () => {
  test('Tinder systemd unit uses Restart=always so clean exits come back up', () => {
    const unit = generateServiceConfig({
      platform: 'linux',
      homeDir: '/home/em/.ember',
      workspaceDir: '/home/em/workspace',
      port: 3002,
      launchCommand: ['/home/em/.local/bin/tinder', 'serve'],
    });
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=2');
  });

  test('POST /admin/restart forwards excludeConversationId and afterCurrentTurn', async () => {
    const calls: Array<{ reason: string; options?: { excludeConversationId?: number; afterCurrentTurn?: boolean } }> = [];
    const ctx = {
      request: new Request('http://127.0.0.1/admin/restart', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'self-update', excludeConversationId: 42, afterCurrentTurn: true }),
      }),
      url: new URL('http://127.0.0.1/admin/restart'),
      path: '/admin/restart',
      runtime: {
        deps: {
          version: '1.15.0',
          restart: (reason: string, options?: { excludeConversationId?: number; afterCurrentTurn?: boolean }) => {
            calls.push({ reason, options });
          },
        },
        scan: () => ({ all: [], byConversation: new Map() }),
        memory: () => ({ totalBytes: 1, availableBytes: 1, level: 'normal' }),
      },
    } as unknown as RouteContext;

    const response = await handleAdminRoutes(ctx);
    expect(response?.status).toBe(200);
    expect(calls).toEqual([
      {
        reason: 'self-update',
        options: { excludeConversationId: 42, afterCurrentTurn: true },
      },
    ]);
  });
});
