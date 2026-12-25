import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import EndpointsSettings from '../src/components/EndpointsSettings';
import ContainerEndpointSetup from '../src/components/ContainerEndpointSetup';
import type { ContainerProbeResult, Instance, PiEndpoint } from '../src/types';

const makeContainerEndpoint = (overrides: Partial<PiEndpoint> = {}): PiEndpoint => ({
  id: 'pi:ember-kiln-research',
  label: 'Research Sandbox',
  url: 'http://127.0.0.1:43200',
  token: 'tok',
  container: {
    runtime: 'podman',
    containerName: 'ember-kiln-research',
    image: 'ember-kiln-developer:1.0.0',
    preset: 'developer',
    hostPort: 43200,
    dataVolume: 'ember-kiln-research-data',
    workspaceVolume: 'ember-kiln-research-workspace',
    cpus: 2,
    memoryMb: 2048,
    lifetime: 'persistent',
    passthrough: {
      providers: true,
      gitIdentity: true,
      ghToken: false,
    },
  },
  ...overrides,
});

const makeDesktopBridge = (overrides: Record<string, unknown> = {}) => ({
  capabilities: { endpointManagement: true, containerManagement: true },
  testPiEndpoint: async () => ({ outcome: 'ready' as const, host: 'Research Sandbox', message: 'Connected' }),
  probeContainerRuntimes: async (): Promise<ContainerProbeResult> => ({
    platform: 'linux',
    arch: 'x64',
    recommendedRuntime: 'podman',
    runtimes: [],
    readyRuntime: 'podman',
    startableRuntime: null,
    availableCredentials: { providers: true, gitIdentity: true, ghToken: false },
  }),
  createContainerKiln: async () => ({ ok: false as const, message: 'stub' }),
  containerKilnAction: async () => ({ ok: true, message: 'Done' }),
  removeContainerKiln: async () => ({ ok: true, message: 'Removed' }),
  ...overrides,
});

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

describe('Container endpoint UI', () => {
  test('EndpointsSettings renders Create a container, container metadata, lifecycle controls, accessible labels, and accurate 3-way Remove copy', () => {
    const endpoints: PiEndpoint[] = [makeContainerEndpoint()];
    const instances: Instance[] = [
      {
        id: 'pi:ember-kiln-research',
        label: 'Research Sandbox',
        kind: 'pi',
        url: 'http://127.0.0.1:43200',
        status: 'ready',
        attachable: true,
        version: '1.0.0',
      },
    ];

    const html = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(
        <EndpointsSettings
          endpoints={endpoints}
          instances={instances}
          onChange={() => {}}
          initialRemovingId="pi:ember-kiln-research"
        />
      )
    );

    expect(html).toContain('Create a container');
    expect(html).toContain('Podman (ember-kiln-research · Developer · Isolated workspace)');
    expect(html).toContain('aria-label="Stop Research Sandbox"');
    expect(html).toContain('aria-label="Restart Research Sandbox"');
    expect(html).toContain('aria-label="Update Kiln in Research Sandbox"');
    expect(html).toContain('Restart');
    expect(html).toContain('Stop');
    expect(html).toContain('Update Kiln');
    expect(html).toContain('Disconnect only');
    expect(html).toContain('Remove container (keep data)');
    expect(html).toContain('Remove container &amp; delete data');
    // Must never claim the container keeps running above destructive delete options.
    expect(html).not.toContain('keeps running, and its conversations stay');
    expect(html).toContain('permanently deletes its conversations and volumes');
  });

  test('EndpointsSettings renders Start on unreachable containers, hides Stop while checking, and formats read-only host folder without CLI jargon', () => {
    const folderEndpoint = makeContainerEndpoint({
      id: 'pi:ember-kiln-docs',
      label: 'Docs Container',
      container: {
        runtime: 'apple-container',
        containerName: 'ember-kiln-docs',
        image: 'ember-kiln-minimal:1.0.0',
        preset: 'minimal',
        hostPort: 43201,
        dataVolume: 'ember-kiln-docs-data',
        workspaceHostPath: '/Users/em/docs',
        workspaceReadOnly: true,
        cpus: 4,
        memoryMb: 4096,
        lifetime: 'ember',
      },
    });

    const unreachableHtml = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(
        <EndpointsSettings
          endpoints={[folderEndpoint]}
          instances={[
            {
              id: folderEndpoint.id,
              label: folderEndpoint.label,
              kind: 'pi',
              url: folderEndpoint.url,
              status: 'unreachable',
              attachable: false,
            },
          ]}
          onChange={() => {}}
        />
      )
    );

    expect(unreachableHtml).toContain('Apple container (ember-kiln-docs · Minimal · /Users/em/docs (read-only))');
    expect(unreachableHtml).not.toContain('(ro)');
    expect(unreachableHtml).toContain('aria-label="Start Docs Container"');
    expect(unreachableHtml).not.toContain('aria-label="Stop Docs Container"');

    const checkingHtml = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(
        <EndpointsSettings
          endpoints={[folderEndpoint]}
          instances={[
            {
              id: folderEndpoint.id,
              label: folderEndpoint.label,
              kind: 'pi',
              url: folderEndpoint.url,
              status: 'checking',
              attachable: false,
            },
          ]}
          onChange={() => {}}
        />
      )
    );

    expect(checkingHtml).not.toContain('aria-label="Stop Docs Container"');
    expect(checkingHtml).not.toContain('aria-label="Start Docs Container"');
    expect(checkingHtml).toContain('aria-label="Restart Docs Container"');
  });

  test('EndpointsSettings hides container creation and lifecycle controls when containerManagement capability is false', () => {
    const endpoint = makeContainerEndpoint();
    const html = withWindow(
      makeDesktopBridge({
        capabilities: { endpointManagement: true, containerManagement: false },
      }),
      () =>
        renderToStaticMarkup(
          <EndpointsSettings
            endpoints={[endpoint]}
            instances={[
              {
                id: endpoint.id,
                label: endpoint.label,
                kind: 'pi',
                url: endpoint.url,
                status: 'ready',
                attachable: true,
              },
            ]}
            onChange={() => {}}
            initialRemovingId={endpoint.id}
          />
        )
    );

    expect(html).not.toContain('Create a container');
    expect(html).not.toContain('aria-label="Stop Research Sandbox"');
    expect(html).not.toContain('Disconnect only');
    expect(html).toContain('Confirm remove');
  });

  test('ContainerEndpointSetup renders macOS Apple container copy, presets, discrete CPU/memory controls, and non-colliding default label', () => {
    const readyProbe: ContainerProbeResult = {
      platform: 'macos',
      arch: 'arm64',
      recommendedRuntime: 'apple-container',
      runtimes: [
        {
          runtime: 'apple-container',
          label: 'Apple container',
          recommended: true,
          installed: true,
          running: true,
          canStart: false,
          version: 'container 0.3.0',
          detail: 'Apple container is running and ready.',
        },
      ],
      readyRuntime: 'apple-container',
      startableRuntime: null,
      availableCredentials: {
        providers: true,
        gitIdentity: true,
        ghToken: true,
      },
    };

    const html = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(
        <ContainerEndpointSetup
          initialProbe={readyProbe}
          existingLabels={['Sandbox']}
          onCreated={() => {}}
        />
      )
    );

    expect(html).toContain('Uses Apple container on macOS 26+');
    expect(html).toContain('value="Sandbox 2"');
    expect(html).toContain('Apple container');
    expect(html).toContain('Developer &amp; research');
    expect(html).toContain('bun');
    expect(html).toContain('uv');
    expect(html).toContain('Minimal');
    expect(html).toContain('Isolated workspace');
    expect(html).toContain('Mount a host folder');
    expect(html).toContain('Model provider credentials');
    expect(html).toContain('Git author name &amp; email');
    expect(html).toContain('GitHub CLI (gh) token');
    expect(html).toContain('role="group" aria-label="Tools included"');
    expect(html).toContain('role="group" aria-label="CPUs"');
    expect(html).toContain('role="group" aria-label="Memory limit"');
    expect(html).toContain('Create container');
    expect(html).not.toContain('type="number"');
  });

  test('ContainerEndpointSetup handles stopped runtime, missing runtime install command, and missing desktop bridge without infinite spinner', () => {
    const stoppedProbe: ContainerProbeResult = {
      platform: 'macos',
      arch: 'arm64',
      recommendedRuntime: 'apple-container',
      runtimes: [
        {
          runtime: 'apple-container',
          label: 'Apple container',
          recommended: true,
          installed: true,
          running: false,
          canStart: true,
          detail: 'Apple container is installed but stopped.',
          startCommand: 'container system start',
        },
      ],
      readyRuntime: null,
      startableRuntime: 'apple-container',
      availableCredentials: { providers: false, gitIdentity: false, ghToken: false },
    };

    const stoppedHtml = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(<ContainerEndpointSetup initialProbe={stoppedProbe} onCreated={() => {}} />)
    );
    expect(stoppedHtml).toContain('Stopped');
    expect(stoppedHtml).toContain('Start Apple container');
    expect(stoppedHtml).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Create container<\/button>/);

    const notInstalledProbe: ContainerProbeResult = {
      platform: 'linux',
      arch: 'x64',
      recommendedRuntime: 'podman',
      runtimes: [
        {
          runtime: 'podman',
          label: 'Podman',
          recommended: true,
          installed: false,
          running: false,
          canStart: false,
          detail: 'Podman is not installed.',
          installCommand: 'sudo apt install -y podman',
        },
      ],
      readyRuntime: null,
      startableRuntime: null,
      availableCredentials: { providers: false, gitIdentity: false, ghToken: false },
    };

    const missingRuntimeHtml = withWindow(makeDesktopBridge(), () =>
      renderToStaticMarkup(<ContainerEndpointSetup initialProbe={notInstalledProbe} onCreated={() => {}} />)
    );
    expect(missingRuntimeHtml).toContain('Not installed');
    expect(missingRuntimeHtml).toContain('sudo apt install -y podman');

    const noApiHtml = withWindow({ capabilities: {} }, () =>
      renderToStaticMarkup(<ContainerEndpointSetup onCreated={() => {}} />)
    );
    expect(noApiHtml).toContain('Open Ember on the desktop');
    expect(noApiHtml).not.toContain('Checking available container runtimes');
  });

  test('ContainerEndpointSetup preserves unchecked credentials across Re-check runtimes and EndpointsSettings avoids double-writing on container actions', async () => {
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
      private _value = '';
      private _checked = false;
      constructor(tag: string, doc: DomDoc) {
        this.tagName = tag.toUpperCase();
        this.ownerDocument = doc;
      }
      get nodeName(): string { return this.tagName; }
      get value(): string { return this._value; }
      set value(v: string) { this._value = String(v); }
      get checked(): boolean { return this._checked; }
      set checked(v: boolean) { this._checked = Boolean(v); }
      get disabled(): boolean { return this.attributes.has('disabled'); }
      set disabled(val: boolean) {
        if (val) this.attributes.set('disabled', '');
        else this.attributes.delete('disabled');
      }
      get type(): string { return this.attributes.get('type') ?? ''; }
      set type(v: string) { this.attributes.set('type', v); }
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
      dispatch(type: string) {
        const path: DomEl[] = [this];
        for (let cur = this.parentNode; cur; cur = cur.parentNode) path.push(cur);
        let stopped = false;
        const event = {
          type,
          target: this,
          currentTarget: this as DomEl,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { stopped = true; },
        };
        for (let i = path.length - 1; i >= 0 && !stopped; i--) {
          event.currentTarget = path[i]!;
          for (const fn of [...(path[i]!.captureListeners.get(type) ?? [])]) fn(event);
        }
        for (let i = 0; i < path.length && !stopped; i++) {
          event.currentTarget = path[i]!;
          for (const fn of [...(path[i]!.listeners.get(type) ?? [])]) fn(event);
        }
      }
      click() {
        if (this.disabled) return;
        if (this.tagName === 'INPUT' && this.type === 'checkbox') {
          this._checked = !this._checked;
        }
        this.dispatch('click');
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

    const probeResult: ContainerProbeResult = {
      platform: 'linux',
      arch: 'x64',
      recommendedRuntime: 'podman',
      runtimes: [
        {
          runtime: 'podman',
          label: 'Podman',
          recommended: true,
          installed: true,
          running: true,
          canStart: false,
          detail: 'Podman is ready.',
        },
      ],
      readyRuntime: 'podman',
      startableRuntime: null,
      availableCredentials: { providers: true, gitIdentity: true, ghToken: false },
    };

    let probeCalls = 0;
    let onChangeCalls = 0;
    let refreshCalls = 0;
    const doc = new DomDoc();
    const win: Record<string, unknown> = {
      Element: DomEl,
      HTMLElement: DomEl,
      HTMLIFrameElement: class {},
      Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
      event: undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      ember: makeDesktopBridge({
        probeContainerRuntimes: async () => {
          probeCalls += 1;
          return probeResult;
        },
      }),
    };
    doc.defaultView = win;
    scope.window = win;
    scope.document = doc;
    scope.Node = win.Node;
    scope.Element = DomEl;
    scope.HTMLElement = DomEl;
    scope.IS_REACT_ACT_ENVIRONMENT = true;

    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    try {
      await React.act(async () => {
        root.render(React.createElement(ContainerEndpointSetup, { onCreated: () => {} }));
        await Promise.resolve();
      });
      expect(probeCalls).toBe(1);

      const checkboxes: DomEl[] = [];
      container.walk((el) => {
        if (el.tagName === 'INPUT' && el.type === 'checkbox') checkboxes.push(el);
      });
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);
      expect(checkboxes[0]!.checked).toBe(true);

      // User explicitly unchecks Model provider credentials.
      await React.act(async () => {
        checkboxes[0]!.click();
      });
      expect(checkboxes[0]!.checked).toBe(false);

      // Click Re-check runtimes: unchecked credential must stay unchecked!
      let recheckBtn: DomEl | null = null;
      container.walk((el) => {
        if (el.tagName === 'BUTTON' && el.textContent.includes('Re-check runtimes')) recheckBtn = el;
      });
      expect(recheckBtn).not.toBeNull();
      await React.act(async () => {
        recheckBtn!.click();
        await Promise.resolve();
      });
      expect(probeCalls).toBe(2);
      expect(checkboxes[0]!.checked).toBe(false);

      // EndpointsSettings container remove must NOT double-write onChange({ piEndpoints }).
      const ep = makeContainerEndpoint();
      await React.act(async () => {
        root.render(
          React.createElement(EndpointsSettings, {
            endpoints: [ep],
            instances: [
              { id: ep.id, label: ep.label, kind: 'pi', url: ep.url, status: 'ready', attachable: true },
            ],
            onChange: () => {
              onChangeCalls += 1;
            },
            onRefreshInstances: () => {
              refreshCalls += 1;
            },
            initialRemovingId: ep.id,
          })
        );
      });
      let disconnectBtn: DomEl | null = null;
      container.walk((el) => {
        if (el.tagName === 'BUTTON' && el.textContent.trim() === 'Disconnect only') disconnectBtn = el;
      });
      expect(disconnectBtn).not.toBeNull();
      await React.act(async () => {
        disconnectBtn!.click();
        await Promise.resolve();
      });
      expect(onChangeCalls).toBe(0);
      expect(refreshCalls).toBe(1);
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
  });
});
