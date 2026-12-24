import { describe, expect, test } from 'bun:test';
import {
  appendPrefillPrompt,
  buildPrivateLinkPrompt,
  classifyGuestLink,
} from '../src/lib/guestLinks';

describe('guestLinks classification & prefill', () => {
  test('classifies localhost, Tailscale, LAN, and private hostnames as private-web', () => {
    expect(classifyGuestLink('http://localhost:3000/dashboard').kind).toBe('private-web');
    expect(classifyGuestLink('localhost:5173').kind).toBe('private-web');
    expect(classifyGuestLink('http://127.0.0.1:8080').kind).toBe('private-web');
    expect(classifyGuestLink('http://[::1]:4000/test').kind).toBe('private-web');
    expect(classifyGuestLink('https://heliograph.tail9a23f.ts.net:8190/preview').kind).toBe('private-web');
    expect(classifyGuestLink('http://100.64.12.9:3000').kind).toBe('private-web');
    expect(classifyGuestLink('http://100.127.255.1:9000').kind).toBe('private-web');
    expect(classifyGuestLink('http://192.168.1.42:3000').kind).toBe('private-web');
    expect(classifyGuestLink('http://10.0.0.5:8000').kind).toBe('private-web');
    expect(classifyGuestLink('http://172.16.5.2:8080').kind).toBe('private-web');
    expect(classifyGuestLink('http://my-mac.local:3000').kind).toBe('private-web');
    expect(classifyGuestLink('http://heliograph:8190').kind).toBe('private-web');
  });

  test('keeps public internet URLs as public-web (including non-CGNAT 100.x)', () => {
    expect(classifyGuestLink('https://github.com/noemit/ember-bots').kind).toBe('public-web');
    expect(classifyGuestLink('https://share.getemberbots.com').kind).toBe('public-web');
    expect(classifyGuestLink('http://100.128.0.1').kind).toBe('public-web');
    expect(classifyGuestLink('http://172.32.0.1').kind).toBe('public-web');
  });

  test('classifies local host files into local-image, local-doc, and local-file', () => {
    expect(classifyGuestLink('/home/em/screenshots/hero.png').kind).toBe('local-image');
    expect(classifyGuestLink('~/Desktop/mockup.webp').kind).toBe('local-image');
    expect(classifyGuestLink('/Users/em/notes/plan.md').kind).toBe('local-doc');
    expect(classifyGuestLink('/tmp/report.html').kind).toBe('local-doc');
    expect(classifyGuestLink('/home/em/workspace/app/src/index.ts').kind).toBe('local-file');
  });

  test('appendPrefillPrompt preserves existing draft and avoids duplicate inserts', () => {
    const prompt = buildPrivateLinkPrompt('http://localhost:3000', 'screenshot');
    expect(prompt).toContain('http://localhost:3000');
    expect(prompt).toContain('screenshot');

    expect(appendPrefillPrompt('', prompt)).toBe(prompt);
    expect(appendPrefillPrompt('Looks great so far!', prompt)).toBe(`Looks great so far!\n\n${prompt}`);
    expect(appendPrefillPrompt(`Looks great so far!\n\n${prompt}`, prompt)).toBe(
      `Looks great so far!\n\n${prompt}`
    );
  });
});
