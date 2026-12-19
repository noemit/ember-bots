import { describe, expect, test } from 'bun:test';
import { instanceMenuState } from '../src/lib/instanceMenu';
import { isLoopbackSshHost } from '../src/components/SshEndpointSetup';
import type { Instance } from '../src/types';

describe('instance Forget menu & loopback SSH grouping', () => {
  test('instanceMenuState offers Forget even on checking/unreachable/hidden instances', () => {
    const checking: Instance = {
      id: 'local',
      label: 'Local',
      kind: 'local',
      url: 'http://127.0.0.1:57123',
      status: 'checking',
      attachable: false,
    };
    const hidden = new Set(['local']);
    expect(instanceMenuState(checking, new Set())).toEqual({ checked: false, canToggle: false, canForget: true });
    expect(instanceMenuState(checking, hidden)).toEqual({ checked: false, canToggle: false, canForget: true });
  });

  test('isLoopbackSshHost separates container/local SSH aliases from remote hosts', () => {
    expect(isLoopbackSshHost({ hostName: '127.0.0.1' })).toBe(true);
    expect(isLoopbackSshHost({ hostName: 'localhost' })).toBe(true);
    expect(isLoopbackSshHost({ hostName: '::1' })).toBe(true);
    expect(isLoopbackSshHost({ hostName: '100.66.91.124' })).toBe(false);
    expect(isLoopbackSshHost({ hostName: undefined })).toBe(false);
  });
});
