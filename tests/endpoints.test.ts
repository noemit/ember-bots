import { describe, expect, test } from 'bun:test';
import { endpointError, endpointTestCopy, endpointIdFrom, maskToken, normalizeEndpointUrl, removeEndpoint, upsertEndpoint } from '../src/lib/endpoints';
import type { PiEndpoint } from '../src/types';

const endpoint = (overrides: Partial<PiEndpoint> = {}): PiEndpoint => ({
  id: 'pi:keep',
  label: 'Keep',
  url: 'http://100.64.0.1:3002',
  token: 'a'.repeat(64),
  ...overrides,
});

describe('endpoint urls', () => {
  test('accepts http(s), bare host:port, and a reverse-proxied path; rejects other schemes', () => {
    expect(normalizeEndpointUrl('http://host:3002/')).toBe('http://host:3002');
    expect(normalizeEndpointUrl('host:3002')).toBe('http://host:3002');
    expect(normalizeEndpointUrl('https://hearth.example.com/base/')).toBe('https://hearth.example.com/base');
    expect(normalizeEndpointUrl('ftp://host')).toBeNull();
    expect(normalizeEndpointUrl('http://user:pass@host')).toBeNull();
    expect(normalizeEndpointUrl('   ')).toBeNull();
  });
});

describe('endpoint ids', () => {
  test('are namespaced with pi: so they cannot collide with OpenChamber instance ids', () => {
    expect(endpointIdFrom('Local', 'http://x:1', [])).toBe('pi:local');
    expect(endpointIdFrom('Keep', 'http://x:1', [])).toBe('pi:keep');
    expect(endpointIdFrom('Studio', 'http://x:1', ['pi:studio'])).toBe('pi:studio-2');
    expect(endpointIdFrom('', 'http://100.64.0.1:3011', [])).toBe('pi:100-64-0-1');
    expect(endpointIdFrom('!!', 'not a url', [])).toBe('pi:hearth');
    // A Hearth endpoint named like the built-in OpenChamber instance stays separate.
    expect(endpointIdFrom('local', 'http://127.0.0.1:3005', [])).not.toBe('local');
  });
});

describe('validation and upsert', () => {
  test('reports the first problem and accepts a good draft', () => {
    expect(endpointError({ label: '', url: 'http://x:1', token: '' })).toContain('name');
    expect(endpointError({ label: 'K', url: 'ftp://host', token: '' })).toContain('http');
    expect(endpointError({ label: 'K', url: 'http://user:pass@host', token: '' })).toContain('http');
    expect(endpointError({ label: 'K', url: 'http://x:1', token: '' })).toContain('bearer token');
    expect(endpointError({ label: 'K', url: 'http://x:1', token: 'synthetic' }, [endpoint({ url: 'http://x:1' })])).toContain('already used');
    // Editing an endpoint does not collide with itself.
    expect(endpointError({ id: 'pi:keep', label: 'K', url: 'http://x:1', token: 'synthetic' }, [endpoint({ url: 'http://x:1' })])).toBeNull();
  });

  test('adds, replaces by id, and removes', () => {
    const list = [endpoint()];
    const added = upsertEndpoint(list, { label: 'Studio', url: '100.64.0.1:3011', token: 't' });
    expect(added).toHaveLength(2);
    expect(added[1]).toMatchObject({ id: 'pi:studio', url: 'http://100.64.0.1:3011' });

    const edited = upsertEndpoint(added, { id: 'pi:keep', label: 'Keep (renamed)', url: 'http://100.64.0.1:3002', token: 'z' });
    expect(edited).toHaveLength(2);
    expect(edited[0]).toMatchObject({ label: 'Keep (renamed)', token: 'z' });

    expect(removeEndpoint(edited, 'pi:studio').map((entry) => entry.id)).toEqual(['pi:keep']);
  });

  test('preserves container metadata on create, update, and edit', () => {
    const container: NonNullable<PiEndpoint['container']> = {
      runtime: 'podman',
      containerName: 'ember-kiln-sandbox',
      image: 'ember-kiln-developer:1.27.0',
      preset: 'developer',
      hostPort: 43002,
      dataVolume: 'ember-kiln-sandbox-data',
      workspaceHostPath: '/home/dev/project',
      workspaceReadOnly: true,
      cpus: 4,
      memoryMb: 4096,
      lifetime: 'ember',
      kilnVersion: '1.27.0',
      passthrough: { providers: true, gitIdentity: true, ghToken: false },
    };
    const created = upsertEndpoint([], {
      id: 'pi:ember-kiln-sandbox',
      label: 'Sandbox',
      url: 'http://127.0.0.1:43002',
      token: 'container-secret',
      container,
    });
    expect(created).toHaveLength(1);
    expect(created[0].container).toEqual(container);

    const renamed = upsertEndpoint(created, {
      ...created[0],
      label: 'Research Sandbox',
    });
    expect(renamed).toHaveLength(1);
    expect(renamed[0].label).toBe('Research Sandbox');
    expect(renamed[0].container).toEqual(container);
  });
});

describe('token masking', () => {
  test('never shows more than the last four characters', () => {
    expect(maskToken('a'.repeat(64))).toBe(`••••••••${'a'.repeat(4)}`);
    expect(maskToken('abc')).toBe('••••');
  });
});


describe('optional Access credentials', () => {
  test('requires the pair, preserves saved-secret markers, and removes both deliberately', () => {
    const draft = { label: 'Studio', url: 'https://kiln.example.com', token: 'bearer', access: { clientId: 'service', clientSecret: '' } };
    expect(endpointError(draft)).toContain('both');
    expect(endpointError({ ...draft, hasAccessSecret: true })).toBeNull();
    const saved = upsertEndpoint([], { ...draft, hasAccessSecret: true });
    expect(saved[0]).toMatchObject({ hasAccessSecret: true, access: { clientId: 'service', clientSecret: '' } });
    const removed = upsertEndpoint(saved, { ...saved[0], access: undefined, hasAccessSecret: undefined });
    expect(removed[0].access).toBeUndefined();
    expect(removed[0].hasAccessSecret).toBeUndefined();
  });
});

describe('connection result copy', () => {
  test('names the host, explains the conclusion, and gives recovery without diagnostics', () => {
    for (const outcome of ['ready', 'unreachable', 'auth-rejected', 'wrong-service', 'tls-error', 'timeout']) {
      const text = endpointTestCopy('Studio Mac', outcome);
      expect(text).toContain('Studio Mac');
      expect(text).not.toMatch(/HTTP [0-9]|undefined|null|stack|!/);
      expect(text).toMatch(outcome === 'ready' ? /answered.*accepted.*token/ : /test again/);
    }
    expect(endpointTestCopy('Studio Mac', 'wrong-service')).toContain('browser UI');
    expect(endpointTestCopy('Studio Mac', 'tls-error')).toContain('certificate');
    expect(endpointTestCopy('Studio Mac', 'timeout')).toContain('time');
  });
});
