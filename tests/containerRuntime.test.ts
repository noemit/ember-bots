import { describe, expect, test } from 'bun:test';
import {
  buildImageCommand,
  CONTAINER_ENTRYPOINT_SCRIPT,
  decodeProcessOutput,
  ensureVolumeCommand,
  generateContainerfile,
  imageExistsCommand,
  inspectVolumeCommand,
  isValidContainerName,
  isValidHostPort,
  isValidImageRef,
  isValidVolumeName,
  isValidWorkspaceHostPath,
  preferredRuntimesForHost,
  probeSingleRuntime,
  removeContainerCommand,
  removeVolumeCommand,
  runContainerCommand,
  seedContainerVolumesCommand,
  slugifyContainerName,
  stopContainerCommand,
  windowsPathToWslPath,
  type ContainerCommandRunner,
} from '../electron/containerRuntime';

describe('containerRuntime cross-platform best practices & command safety', () => {
  test('prefers Apple container on macOS 26+ Apple Silicon, Podman on Linux/Windows/older Mac', () => {
    expect(preferredRuntimesForHost({ platform: 'darwin', arch: 'arm64', darwinMajor: 25 })[0]).toBe(
      'apple-container'
    );
    expect(preferredRuntimesForHost({ platform: 'darwin', arch: 'arm64', darwinMajor: 24 })[0]).toBe('podman');
    expect(preferredRuntimesForHost({ platform: 'darwin', arch: 'x64', darwinMajor: 25 })[0]).toBe('podman');
    expect(preferredRuntimesForHost({ platform: 'linux', arch: 'x64' })).toEqual(['podman', 'docker']);
    expect(preferredRuntimesForHost({ platform: 'win32', arch: 'x64' })).toEqual([
      'podman',
      'wsl-podman',
      'docker',
    ]);
  });

  test('strictly validates container names, volume names, image refs, ports, and workspace paths', () => {
    expect(slugifyContainerName('Data Research Lab!')).toBe('ember-kiln-data-research-lab');
    expect(slugifyContainerName('---')).toBe('ember-kiln-sandbox');
    expect(isValidContainerName('ember-kiln-sandbox')).toBe(true);
    expect(isValidContainerName('--privileged')).toBe(false);
    expect(isValidContainerName('ember-kiln-a;rm -rf /')).toBe(false);

    expect(isValidVolumeName('ember-kiln-sandbox-data')).toBe(true);
    expect(isValidVolumeName('ember-kiln-sandbox-workspace')).toBe(true);
    expect(isValidVolumeName('--all')).toBe(false);
    expect(isValidVolumeName('/etc')).toBe(false);
    expect(isValidVolumeName('ember-kiln-sandbox-data:ro')).toBe(false);

    expect(isValidImageRef('ember-kiln-developer:1.27.0')).toBe(true);
    expect(isValidImageRef('ghcr.io/org/image@sha256:abcdef0123456789')).toBe(true);
    expect(isValidImageRef('--privileged')).toBe(false);
    expect(isValidImageRef('-v')).toBe(false);
    expect(isValidImageRef('image with space')).toBe(false);

    expect(isValidHostPort(41234)).toBe(true);
    expect(isValidHostPort(1024)).toBe(true);
    expect(isValidHostPort(80)).toBe(false);
    expect(isValidHostPort(70000)).toBe(false);

    expect(isValidWorkspaceHostPath('/home/em/projects/app')).toBe(true);
    expect(isValidWorkspaceHostPath('C:\\Users\\em\\work')).toBe(true);
    expect(isValidWorkspaceHostPath('\\\\wsl.localhost\\Ubuntu\\home\\em\\repo')).toBe(true);
    expect(isValidWorkspaceHostPath('\\\\wsl$\\Debian\\srv\\app')).toBe(true);
    expect(isValidWorkspaceHostPath('relative/path')).toBe(false);
    expect(isValidWorkspaceHostPath('--privileged')).toBe(false);
    expect(isValidWorkspaceHostPath('/home/em/foo:rw')).toBe(false);
    expect(isValidWorkspaceHostPath('/home/em/foo,bar')).toBe(false);
    expect(isValidWorkspaceHostPath('C:\\Users\\em\\bad:name')).toBe(false);
    expect(isValidWorkspaceHostPath('/home/em/bad\npath')).toBe(false);
  });

  test('converts Windows drive paths and WSL UNC paths to WSL2 mount paths cleanly', () => {
    expect(windowsPathToWslPath('C:\\Users\\em\\Projects\\app')).toBe('/mnt/c/Users/em/Projects/app');
    expect(windowsPathToWslPath('D:/Data/analysis')).toBe('/mnt/d/Data/analysis');
    expect(windowsPathToWslPath('c:\\')).toBe('/mnt/c');
    expect(windowsPathToWslPath('E:')).toBe('/mnt/e');
    expect(windowsPathToWslPath('\\\\wsl.localhost\\Ubuntu\\home\\em\\repo')).toBe('/home/em/repo');
    expect(windowsPathToWslPath('\\\\wsl$\\Debian\\srv\\data\\')).toBe('/srv/data');
    expect(windowsPathToWslPath('\\\\wsl.localhost\\Ubuntu\\')).toBe('/');
  });

  test('decodes UTF-16LE wsl.exe stderr without NUL-byte corruption', () => {
    const utf16 = Buffer.from('\ufeffNo installed distributions\r\n', 'utf16le');
    expect(decodeProcessOutput(utf16, true)).toBe('No installed distributions\r\n');
    expect(decodeProcessOutput(Buffer.from('podman version 5.4.0\n', 'utf8'), true)).toBe('podman version 5.4.0\n');
  });

  test('developer Containerfile fixes bun/uv env, installs gh, disables autoreload, and uses kiln home', () => {
    const dev = generateContainerfile('developer', 'tinder-linux-x64');
    expect(dev).toContain('env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh');
    expect(dev).toContain('curl -fsSL https://bun.sh/install | env BUN_INSTALL=/usr/local bash');
    expect(dev).not.toContain('BUN_INSTALL=/usr/local curl');
    expect(dev).not.toContain('|| true');
    expect(dev).toContain('/usr/local/bin/bun --version');
    expect(dev).toContain('/usr/local/bin/uv --version');
    expect(dev).toContain(' gh ');
    expect(dev).toContain('sqlite3');
    expect(dev).toContain('jq');
    expect(dev).toContain('pandoc');
    expect(dev).toContain('poppler-utils');
    expect(dev).toContain('ripgrep');
    expect(dev).toContain('useradd --home-dir /var/lib/kiln --no-create-home --uid 1000');
    expect(dev).toContain('USER kiln');
    expect(dev).toContain('HEARTH_AUTORELOAD=0');
    expect(dev).toContain('DO_NOT_TRACK=1');
    expect(dev).toContain('BUN_ENABLE_CRASH_REPORTING=0');
    expect(dev).toContain('BUN_CRASH_REPORT_URL=""');
    expect(dev).toContain('NODE_USE_SYSTEM_CA=1');
    expect(dev).toContain('COPY tinder-linux-x64 /usr/local/bin/tinder');

    expect(CONTAINER_ENTRYPOINT_SCRIPT).toContain('export HEARTH_AUTORELOAD="0"');
    expect(CONTAINER_ENTRYPOINT_SCRIPT).toContain('gh auth setup-git');
    expect(CONTAINER_ENTRYPOINT_SCRIPT).toContain('--bind 0.0.0.0');
    expect(CONTAINER_ENTRYPOINT_SCRIPT).not.toContain('/run/ember-seed');

    const min = generateContainerfile('minimal', 'tinder-linux-x64');
    expect(min).not.toContain('pandoc');
    expect(min).not.toContain('bun.sh/install');
    expect(min).toContain('USER kiln');
    expect(min).toContain('HEARTH_AUTORELOAD=0');
  });

  test('builds hardened loopback-only run, build, seed, stop, and remove commands across runtimes', () => {
    const apple = runContainerCommand({
      runtime: 'apple-container',
      hostPlatform: 'darwin',
      containerName: 'ember-kiln-sandbox',
      image: 'ember-kiln-developer-amd64:1.27.0',
      hostPort: 41234,
      dataVolume: 'ember-kiln-sandbox-data',
      workspaceVolume: 'ember-kiln-sandbox-workspace',
      cpus: 2,
      memoryMb: 2048,
      lifetime: 'persistent',
      platform: 'linux/amd64',
    });
    expect(apple.file).toBe('container');
    expect(apple.args).toContain('--platform');
    expect(apple.args).toContain('linux/amd64');
    expect(apple.args).toContain('--publish');
    expect(apple.args).toContain('127.0.0.1:41234:3002');
    expect(apple.args).toContain('ember-kiln-sandbox-data:/var/lib/kiln');
    expect(apple.args).toContain('ember-kiln-sandbox-workspace:/workspace');
    expect(apple.args.some((a) => a.includes('/run/ember-seed'))).toBe(false);
    expect(apple.args).not.toContain('--restart=unless-stopped');

    // Rootless Linux Podman gets explicit uid/gid keep-id mapping and restart policy for persistent lifetime.
    const linuxPodman = runContainerCommand({
      runtime: 'podman',
      hostPlatform: 'linux',
      rootless: true,
      containerName: 'ember-kiln-lab',
      image: 'ember-kiln-developer:1.27.0',
      hostPort: 42000,
      dataVolume: 'ember-kiln-lab-data',
      workspaceHostPath: '/home/em/projects/analysis',
      workspaceReadOnly: true,
      workspaceVolume: 'ember-kiln-lab-workspace',
      cpus: 4,
      memoryMb: 4096,
      lifetime: 'persistent',
    });
    expect(linuxPodman.file).toBe('podman');
    expect(linuxPodman.args).toContain('--userns=keep-id:uid=1000,gid=1000');
    expect(linuxPodman.args).toContain('--restart=unless-stopped');
    expect(linuxPodman.args).toContain('--cap-drop=ALL');
    expect(linuxPodman.args).toContain('--security-opt=no-new-privileges:true');
    expect(linuxPodman.args).toContain('127.0.0.1:42000:3002');
    expect(linuxPodman.args).toContain('/home/em/projects/analysis:/workspace:ro');

    // Rootful Linux Podman MUST NOT receive --userns=keep-id, and ember lifetime omits restart policy.
    const rootfulPodman = runContainerCommand({
      runtime: 'podman',
      hostPlatform: 'linux',
      rootless: false,
      containerName: 'ember-kiln-rootful',
      image: 'ember-kiln-minimal:1.27.0',
      hostPort: 42001,
      dataVolume: 'ember-kiln-rootful-data',
      workspaceVolume: 'ember-kiln-rootful-workspace',
      cpus: 2,
      memoryMb: 2048,
      lifetime: 'ember',
    });
    expect(rootfulPodman.args.some((a) => a.startsWith('--userns='))).toBe(false);
    expect(rootfulPodman.args).not.toContain('--restart=unless-stopped');

    // macOS Podman omits --userns=keep-id even if rootless is true.
    const macPodman = runContainerCommand({
      runtime: 'podman',
      hostPlatform: 'darwin',
      rootless: true,
      containerName: 'ember-kiln-mac',
      image: 'ember-kiln-minimal:1.27.0',
      hostPort: 42002,
      dataVolume: 'ember-kiln-mac-data',
      workspaceVolume: 'ember-kiln-mac-workspace',
      cpus: 2,
      memoryMb: 2048,
    });
    expect(macPodman.args.some((a) => a.startsWith('--userns='))).toBe(false);

    // WSL2 rootless Podman gets keep-id and WSL path translation.
    const wsl = runContainerCommand({
      runtime: 'wsl-podman',
      hostPlatform: 'win32',
      rootless: true,
      containerName: 'ember-kiln-pc',
      image: 'ember-kiln-developer:1.27.0',
      hostPort: 43000,
      dataVolume: 'ember-kiln-pc-data',
      workspaceHostPath: 'C:\\Users\\em\\work',
      workspaceVolume: 'ember-kiln-pc-workspace',
      cpus: 2,
      memoryMb: 2048,
    });
    expect(wsl.file).toBe('wsl.exe');
    expect(wsl.args.slice(0, 3)).toEqual(['--', 'podman', 'run']);
    expect(wsl.args).toContain('--userns=keep-id:uid=1000,gid=1000');
    expect(wsl.args).toContain('/mnt/c/Users/em/work:/workspace');

    // Docker clamps cpus/memory and enforces security flags.
    const docker = runContainerCommand({
      runtime: 'docker',
      hostPlatform: 'linux',
      containerName: 'ember-kiln-doc',
      image: 'ember-kiln-minimal:1.27.0',
      hostPort: 44000,
      dataVolume: 'ember-kiln-doc-data',
      workspaceVolume: 'ember-kiln-doc-workspace',
      cpus: 99,
      memoryMb: 128,
      lifetime: 'persistent',
    });
    expect(docker.file).toBe('docker');
    expect(docker.args).toContain('--cap-drop=ALL');
    expect(docker.args).toContain('--security-opt=no-new-privileges:true');
    expect(docker.args).toContain('--restart=unless-stopped');
    expect(docker.args[docker.args.indexOf('--cpus') + 1]).toBe('32');
    expect(docker.args[docker.args.indexOf('--memory') + 1]).toBe('512m');

    // One-shot stdin seed container initializes ownership cleanly with --user 0:0 and --rm -i.
    const seed = seedContainerVolumesCommand({
      runtime: 'podman',
      hostPlatform: 'linux',
      rootless: true,
      image: 'ember-kiln-developer:1.27.0',
      dataVolume: 'ember-kiln-lab-data',
      workspaceVolume: 'ember-kiln-lab-workspace',
      platform: 'linux/amd64',
    });
    expect(seed.args).toContain('--rm');
    expect(seed.args).toContain('-i');
    expect(seed.args).toContain('--user');
    expect(seed.args).toContain('0:0');
    expect(seed.args).toContain('--userns=keep-id:uid=1000,gid=1000');
    expect(seed.args).toContain('--platform');
    expect(seed.args).toContain('linux/amd64');
    expect(seed.args).toContain('ember-kiln-lab-data:/var/lib/kiln');
    expect(seed.args).toContain('ember-kiln-lab-workspace:/workspace');

    // Build command maps WSL paths and optional platform.
    const wslBuild = buildImageCommand(
      'wsl-podman',
      'ember-kiln-developer:1.27.0',
      'C:\\Users\\em\\cache\\Containerfile',
      'C:\\Users\\em\\cache',
      'linux/amd64'
    );
    expect(wslBuild.file).toBe('wsl.exe');
    expect(wslBuild.args).toContain('--platform');
    expect(wslBuild.args).toContain('/mnt/c/Users/em/cache/Containerfile');

    // Stop timeout & remove force flags.
    expect(stopContainerCommand('podman', 'ember-kiln-lab', 4).args).toEqual(['stop', '-t', '4', 'ember-kiln-lab']);
    expect(removeContainerCommand('apple-container', 'ember-kiln-lab').args).toEqual(['rm', '--force', 'ember-kiln-lab']);
    expect(removeContainerCommand('docker', 'ember-kiln-lab').args).toEqual(['rm', '-f', 'ember-kiln-lab']);
    expect(imageExistsCommand('apple-container', 'ember-kiln-minimal:1.27.0').args).toEqual([
      'image',
      'inspect',
      'ember-kiln-minimal:1.27.0',
    ]);
  });

  test('rejects flag and path injection in run/build/volume commands', () => {
    expect(() => ensureVolumeCommand('podman', '--all')).toThrow();
    expect(() => removeVolumeCommand('apple-container', '--all')).toThrow();
    expect(() => removeVolumeCommand('docker', '/etc')).toThrow();
    expect(() => inspectVolumeCommand('docker', 'evil:vol')).toThrow();
    expect(() => buildImageCommand('docker', '--privileged', '/tmp/Containerfile', '/tmp')).toThrow();
    expect(() =>
      runContainerCommand({
        runtime: 'docker',
        hostPlatform: 'linux',
        containerName: '--privileged',
        image: 'ember-kiln-minimal:1.27.0',
        hostPort: 44000,
        dataVolume: 'ember-kiln-doc-data',
        workspaceVolume: 'ember-kiln-doc-workspace',
        cpus: 2,
        memoryMb: 2048,
      })
    ).toThrow();
    expect(() =>
      runContainerCommand({
        runtime: 'docker',
        hostPlatform: 'linux',
        containerName: 'ember-kiln-doc',
        image: '--privileged',
        hostPort: 44000,
        dataVolume: 'ember-kiln-doc-data',
        workspaceVolume: 'ember-kiln-doc-workspace',
        cpus: 2,
        memoryMb: 2048,
      })
    ).toThrow();
    expect(() =>
      runContainerCommand({
        runtime: 'docker',
        hostPlatform: 'linux',
        containerName: 'ember-kiln-doc',
        image: 'ember-kiln-minimal:1.27.0',
        hostPort: 44000,
        dataVolume: '/etc',
        workspaceVolume: 'ember-kiln-doc-workspace',
        cpus: 2,
        memoryMb: 2048,
      })
    ).toThrow();
    expect(() =>
      runContainerCommand({
        runtime: 'docker',
        hostPlatform: 'linux',
        containerName: 'ember-kiln-doc',
        image: 'ember-kiln-minimal:1.27.0',
        hostPort: 44000,
        dataVolume: 'ember-kiln-doc-data',
        workspaceHostPath: '/tmp/foo:rw',
        workspaceVolume: 'ember-kiln-doc-workspace',
        cpus: 2,
        memoryMb: 2048,
      })
    ).toThrow();
  });

  test('probeSingleRuntime detects rootless vs rootful Podman, Apple container, WSL2 Podman, and Docker', async () => {
    const appleStopped: ContainerCommandRunner = async (file, args) => {
      if (file === 'container' && args[0] === '--version') return { code: 0, stdout: 'container 0.9.0\n', stderr: '' };
      if (file === 'container' && args[0] === 'system' && args[1] === 'status') {
        return { code: 1, stdout: '', stderr: 'apiserver is not running' };
      }
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };
    const appleRes = await probeSingleRuntime(
      'apple-container',
      { platform: 'darwin', arch: 'arm64', darwinMajor: 25 },
      true,
      appleStopped
    );
    expect(appleRes.installed).toBe(true);
    expect(appleRes.running).toBe(false);
    expect(appleRes.canStart).toBe(true);

    const podmanRootful: ContainerCommandRunner = async (file, args) => {
      if (file === 'podman' && args[0] === '--version') return { code: 0, stdout: 'podman 5.4.0\n', stderr: '' };
      if (file === 'podman' && args[0] === 'info') return { code: 0, stdout: 'false\n', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };
    const rootfulRes = await probeSingleRuntime('podman', { platform: 'linux', arch: 'x64' }, true, podmanRootful);
    expect(rootfulRes.running).toBe(true);
    expect(rootfulRes.rootless).toBe(false);
    expect(rootfulRes.label).toBe('Podman');

    const wslRunning: ContainerCommandRunner = async (file, args) => {
      if (file === 'wsl.exe' && args[2] === '--version') return { code: 0, stdout: 'podman 5.3.0\n', stderr: '' };
      if (file === 'wsl.exe' && args[2] === 'info') return { code: 0, stdout: 'true\n', stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };
    const wslRes = await probeSingleRuntime('wsl-podman', { platform: 'win32', arch: 'x64' }, false, wslRunning);
    expect(wslRes.installed).toBe(true);
    expect(wslRes.running).toBe(true);
    expect(wslRes.rootless).toBe(true);

    const dockerStopped: ContainerCommandRunner = async (file, args) => {
      if (file === 'docker' && args[0] === '--version') return { code: 0, stdout: 'Docker 27.0.0\n', stderr: '' };
      if (file === 'docker' && args[0] === 'info') return { code: 1, stdout: '', stderr: 'Cannot connect' };
      return { code: 1, stdout: '', stderr: 'not found', errorCode: 'ENOENT' };
    };
    const dockerRes = await probeSingleRuntime('docker', { platform: 'linux', arch: 'x64' }, false, dockerStopped);
    expect(dockerRes.installed).toBe(true);
    expect(dockerRes.running).toBe(false);
  });
});
