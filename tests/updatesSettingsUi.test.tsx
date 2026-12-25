import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import DesktopUpdates from '../src/components/DesktopUpdates';
import UpdateCheckSummary from '../src/components/UpdateCheckSummary';
import { UpdatesSection, updatesAttentionState } from '../src/components/SettingsPanel';
import { DEFAULT_SETTINGS } from '../src/hooks/useEmberSettings';
import type { Instance, UpdateSnapshot } from '../src/types';

function withWindow<T>(ember: Record<string, unknown>, run: () => T): T {
  const scope = globalThis as { window?: unknown };
  const prevWindow = scope.window;
  scope.window = { ember };
  try {
    return run();
  } finally {
    if (prevWindow === undefined) delete scope.window;
    else scope.window = prevWindow;
  }
}

const countMatches = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

describe('UpdateCheckSummary', () => {
  test('renders quiet idle check results and suppresses duplicate status during active or disabled phases', () => {
    const idleCurrent = renderToStaticMarkup(
      <UpdateCheckSummary
        snapshot={{
          supported: true,
          currentVersion: '1.20.0',
          phase: 'idle',
          lastCheckResult: 'current',
          lastCheckedAt: Date.UTC(2026, 0, 15, 12, 0, 0),
        }}
      />
    );
    expect(idleCurrent).toContain('Installed: Ember 1.20.0');
    expect(idleCurrent).toContain('Ember is up to date with the stable GitHub release.');
    expect(countMatches(idleCurrent, /role="status"/g)).toBe(1);

    const disabled = renderToStaticMarkup(
      <UpdateCheckSummary
        snapshot={{
          supported: false,
          currentVersion: '1.20.0-canary',
          phase: 'disabled',
        }}
      />
    );
    expect(disabled).toContain('Installed: Ember 1.20.0-canary');
    expect(disabled).not.toContain('Ember has not checked GitHub yet.');

    for (const phase of ['checking', 'available', 'downloading', 'downloaded', 'error'] as const) {
      const html = renderToStaticMarkup(
        <UpdateCheckSummary
          snapshot={{
            supported: true,
            currentVersion: '1.20.0',
            phase,
            version: '1.21.0',
            lastCheckResult: phase === 'error' ? 'failed' : 'available',
          }}
        />
      );
      expect(html).toContain('Installed: Ember 1.20.0');
      expect(countMatches(html, /role="status"/g)).toBe(0);
    }
  });
});

describe('DesktopUpdates placement="settings"', () => {
  const renderWithSnapshot = async (snapshot: UpdateSnapshot) => {
    const scope = globalThis as Record<string, unknown>;
    const prevWindow = scope.window;
    const prevDoc = scope.document;
    const prevNode = scope.Node;
    const prevElement = scope.Element;
    const prevHTMLElement = scope.HTMLElement;
    const prevAct = scope.IS_REACT_ACT_ENVIRONMENT;

    type Listener = (ev: unknown) => void;
    class DomText {
      nodeType = 3;
      nodeValue: string;
      parentNode: DomEl | null = null;
      ownerDocument: DomDoc;
      constructor(value: string, doc: DomDoc) {
        this.nodeValue = value;
        this.ownerDocument = doc;
      }
      set data(v: string) { this.nodeValue = String(v); }
      get data() { return this.nodeValue; }
      get textContent() { return this.nodeValue; }
      set textContent(v: string) { this.nodeValue = String(v); }
    }
    class DomEl {
      nodeType = 1;
      tagName: string;
      namespaceURI = 'http://www.w3.org/1999/xhtml';
      childNodes: Array<DomEl | DomText> = [];
      parentNode: DomEl | null = null;
      ownerDocument: DomDoc;
      attributes = new Map<string, string>();
      listeners = new Map<string, Set<Listener>>();
      captureListeners = new Map<string, Set<Listener>>();
      style: Record<string, string> = {};
      constructor(tag: string, doc: DomDoc) {
        this.tagName = tag.toUpperCase();
        this.ownerDocument = doc;
      }
      get disabled(): boolean { return this.attributes.has('disabled'); }
      set disabled(val: boolean) {
        if (val) this.attributes.set('disabled', '');
        else this.attributes.delete('disabled');
      }
      set className(val: string) { this.attributes.set('class', val); }
      get className() { return this.attributes.get('class') ?? ''; }
      get parentElement() { return this.parentNode; }
      get firstChild() { return this.childNodes[0] ?? null; }
      get textContent(): string { return this.childNodes.map((c) => c.textContent).join(''); }
      set textContent(v: string) {
        this.childNodes = v ? [new DomText(String(v), this.ownerDocument)] : [];
        for (const c of this.childNodes) c.parentNode = this;
      }
      appendChild<T extends DomEl | DomText>(child: T): T {
        this.removeChild(child);
        this.childNodes.push(child);
        child.parentNode = this;
        return child;
      }
      removeChild<T extends DomEl | DomText>(child: T): T {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      }
      insertBefore<T extends DomEl | DomText>(child: T, before: DomEl | DomText | null): T {
        this.removeChild(child);
        const idx = before ? this.childNodes.indexOf(before) : -1;
        if (idx < 0) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        child.parentNode = this;
        return child;
      }
      setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
      removeAttribute(name: string) { this.attributes.delete(name); }
      getAttribute(name: string) { return this.attributes.get(name) ?? null; }
      hasAttribute(name: string) { return this.attributes.has(name); }
      addEventListener(type: string, fn: Listener, capture = false) {
        const map = capture ? this.captureListeners : this.listeners;
        if (!map.has(type)) map.set(type, new Set());
        map.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: Listener, capture = false) {
        const map = capture ? this.captureListeners : this.listeners;
        map.get(type)?.delete(fn);
      }
      walk(visitor: (el: DomEl) => void) {
        visitor(this);
        for (const c of this.childNodes) {
          if (c instanceof DomEl) c.walk(visitor);
        }
      }
    }
    class DomDoc {
      nodeType = 9;
      documentElement: DomEl;
      body: DomEl;
      defaultView: Record<string, unknown> | null = null;
      constructor() {
        this.documentElement = new DomEl('html', this);
        this.body = new DomEl('body', this);
        this.documentElement.appendChild(this.body);
      }
      createElement(tag: string) { return new DomEl(tag, this); }
      createElementNS(_ns: string, tag: string) { return new DomEl(tag, this); }
      createTextNode(val: string) { return new DomText(val, this); }
      addEventListener() {}
      removeEventListener() {}
    }

    const doc = new DomDoc();
    const win: Record<string, unknown> = {
      Element: DomEl,
      HTMLElement: DomEl,
      HTMLIFrameElement: class {},
      Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
      event: undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      ember: {
        capabilities: { desktopUpdates: true },
        getUpdateState: async () => snapshot,
        onUpdateState: () => () => {},
        updateAction: async () => snapshot,
        openExternal: async () => {},
      },
    };
    doc.defaultView = win;
    scope.window = win;
    scope.document = doc;
    scope.Node = win.Node;
    scope.Element = DomEl;
    scope.HTMLElement = DomEl;
    scope.IS_REACT_ACT_ENVIRONMENT = true;

    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const root = createRoot(host as unknown as Element);

    try {
      await React.act(async () => {
        root.render(React.createElement(DesktopUpdates, { placement: 'settings' }));
        await Promise.resolve();
      });

      const buttons: Array<{ text: string; disabled: boolean }> = [];
      const roles: Array<{ role: string; text: string; valuenow: string | null }> = [];
      host.walk((el) => {
        if (el.tagName === 'BUTTON') {
          buttons.push({ text: el.textContent.trim(), disabled: el.disabled });
        }
        const role = el.getAttribute('role');
        if (role) {
          roles.push({ role, text: el.textContent.trim(), valuenow: el.getAttribute('aria-valuenow') });
        }
      });
      return { text: host.textContent, buttons, roles };
    } finally {
      await React.act(async () => {
        root.unmount();
      });
      if (prevWindow === undefined) delete scope.window;
      else scope.window = prevWindow;
      if (prevDoc === undefined) delete scope.document;
      else scope.document = prevDoc;
      if (prevNode === undefined) delete scope.Node;
      else scope.Node = prevNode;
      if (prevElement === undefined) delete scope.Element;
      else scope.Element = prevElement;
      if (prevHTMLElement === undefined) delete scope.HTMLElement;
      else scope.HTMLElement = prevHTMLElement;
      if (prevAct === undefined) delete scope.IS_REACT_ACT_ENVIRONMENT;
      else scope.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  };

  test('renders accurate non-duplicated controls across idle, checking, available, downloading, downloaded, and error phases', async () => {
    const idle = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'idle',
      lastCheckResult: 'current',
    });
    expect(idle.buttons.map((b) => b.text)).toEqual(['Check for updates', 'Open Releases']);
    expect(idle.roles.filter((r) => r.role === 'status')).toHaveLength(1);

    const checking = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'checking',
    });
    expect(checking.buttons.find((b) => b.text === 'Checking…')?.disabled).toBe(true);
    expect(checking.roles.filter((r) => r.role === 'status')).toHaveLength(1);

    const available = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'available',
      version: '1.21.0',
      lastCheckResult: 'available',
    });
    expect(available.buttons.map((b) => b.text)).toEqual(['Download update', 'Check again', 'Open Releases']);
    expect(available.roles.filter((r) => r.role === 'status')).toHaveLength(1);
    expect(available.text).not.toContain('Update details');

    const downloading = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'downloading',
      version: '1.21.0',
      progress: 63.6,
    });
    expect(downloading.buttons.find((b) => b.text === 'Downloading…')?.disabled).toBe(true);
    expect(downloading.roles.find((r) => r.role === 'progressbar')?.valuenow).toBe('64');
    expect(downloading.text).toContain('64%');

    const downloaded = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'downloaded',
      version: '1.21.0',
      lastCheckResult: 'available',
    });
    expect(downloaded.buttons.map((b) => b.text)).toEqual(['Restart and install', 'Check again', 'Open Releases']);
    expect(downloaded.roles.filter((r) => r.role === 'status')).toHaveLength(1);

    const downloadError = await renderWithSnapshot({
      supported: true,
      currentVersion: '1.20.0',
      phase: 'error',
      version: '1.21.0',
      message: 'Network interrupted.',
      lastCheckResult: 'failed',
    });
    expect(downloadError.buttons.map((b) => b.text)).toEqual(['Retry', 'Check again', 'Open Releases']);
    expect(downloadError.roles.filter((r) => r.role === 'alert')).toHaveLength(1);
    expect(downloadError.roles.filter((r) => r.role === 'status')).toHaveLength(0);
    expect(downloadError.text).not.toContain('choose Check for updates');
  });
});

describe('SettingsPanel Updates section & InstanceBar wiring', () => {
  test('renders remote-browser fallback with KilnUpdates and desktop view cleanly', () => {
    const olderInstance: Instance = {
      id: 'pi:studio',
      label: 'Studio Mac',
      kind: 'pi',
      url: 'http://100.64.0.10:3002',
      status: 'ready',
      attachable: true,
      version: '0.1.0',
    };

    const remoteHtml = withWindow(
      {
        capabilities: { endpointManagement: false, desktopUpdates: false },
      },
      () =>
        renderToStaticMarkup(
          <UpdatesSection
            settings={DEFAULT_SETTINGS}
            instances={[olderInstance]}
            onChange={() => {}}
          />
        )
    );

    expect(remoteHtml).toContain('Ember desktop updates');
    expect(remoteHtml).toContain('Desktop app updates are checked from the Ember desktop app on your computer.');
    expect(remoteHtml).toContain('Kiln updates');
    expect(remoteHtml).toContain('Studio Mac');
    expect(remoteHtml).toContain('Update recommended');

    const desktopHtml = withWindow(
      {
        capabilities: { endpointManagement: true, desktopUpdates: true },
        getUpdateState: async () => null,
        onUpdateState: () => () => {},
        openExternal: async () => {},
      },
      () =>
        renderToStaticMarkup(
          <UpdatesSection
            settings={DEFAULT_SETTINGS}
            instances={[olderInstance]}
            onChange={() => {}}
          />
        )
    );
    expect(desktopHtml).toContain('Ember desktop updates');
    expect(desktopHtml).toContain('Ember is reading the desktop update status');
    expect(desktopHtml).toContain('Kiln updates');
  });

  test('computes Updates attention state across desktop phases and older Kiln hosts, with accessible sidebar markup', () => {
    const upToDate: Instance = {
      id: 'pi:local',
      label: 'This computer',
      kind: 'pi',
      url: 'http://127.0.0.1:3002',
      status: 'ready',
      attachable: true,
      version: '1.0.0',
    };
    const olderHost: Instance = {
      id: 'pi:studio',
      label: 'Studio Mac',
      kind: 'pi',
      url: 'http://100.64.0.10:3002',
      status: 'ready',
      attachable: true,
      version: '0.1.0',
    };

    expect(updatesAttentionState(null, [upToDate])).toEqual({ needsAttention: false, label: 'Update available' });
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'idle' }, [upToDate]).needsAttention).toBe(false);
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'available', version: '1.21.0' }, [upToDate])).toEqual({ needsAttention: true, label: 'Update available' });
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'downloading', version: '1.21.0', progress: 40 }, [upToDate])).toEqual({ needsAttention: true, label: 'Downloading update' });
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'downloaded', version: '1.21.0' }, [upToDate])).toEqual({ needsAttention: true, label: 'Update ready' });
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'error', version: '1.21.0' }, [upToDate])).toEqual({ needsAttention: true, label: 'Update needs attention' });
    expect(updatesAttentionState({ supported: true, currentVersion: '1.20.0', phase: 'error' }, [upToDate]).needsAttention).toBe(false);
    expect(updatesAttentionState(null, [upToDate, olderHost])).toEqual({ needsAttention: true, label: 'Update available' });

    const panelSrc = readFileSync(new URL('../src/components/SettingsPanel.tsx', import.meta.url), 'utf8');
    expect(panelSrc).toContain('aria-hidden="true"');
    expect(panelSrc).toContain('<span className="sr-only">{updatesAttentionLabel}</span>');
    expect(panelSrc).not.toContain('bg-highlight" aria-label=');

    const barSrc = readFileSync(new URL('../src/components/InstanceBar.tsx', import.meta.url), 'utf8');
    expect(barSrc).toContain('Settings → Updates');
    expect(barSrc).not.toContain('Kiln updates in Instance settings');
    expect(barSrc).toContain('onOpenUpdateSettings');
  });
});
