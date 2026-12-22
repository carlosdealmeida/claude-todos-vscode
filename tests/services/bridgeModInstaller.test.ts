import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeModInstaller, PLUGIN_DIRS_ENV, splitPluginDirs } from '../../src/services/bridgeModInstaller';
import { ClaudeSettingsFile } from '../../src/services/claudeSettings';

const FILES = {
  '.claude-plugin/plugin.json': '{"name":"todos-panel-bridge","version":"9.9.9"}\n',
  'hooks/hooks.json': '{"modules":["./register.ts"]}\n',
  'hooks/register.ts': 'export const register = () => {}\n',
  'hooks/state.ts': 'export const BRIDGE_SCHEMA = 1;\n',
};

describe('BridgeModInstaller', () => {
  let claudeDir: string;
  let settingsPath: string;
  beforeEach(() => {
    claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-mod-'));
    settingsPath = path.join(claudeDir, 'settings.json');
  });
  afterEach(() => fs.rmSync(claudeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const make = (files: Record<string, string> = FILES, now = 1_000) =>
    new BridgeModInstaller(claudeDir, new ClaudeSettingsFile(settingsPath), { files, now: () => now, delimiter: ';' });
  const settings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  const modDir = () => path.join(claudeDir, '.vscode-todos-bridge', 'mod', 'todos-panel-bridge');

  it('installs into a missing settings.json: files, env entry and install time', () => {
    expect(make().install()).toEqual({ changed: true, path: settingsPath });
    expect(settings()).toEqual({ env: { [PLUGIN_DIRS_ENV]: modDir() } });
    expect(fs.readFileSync(path.join(modDir(), 'hooks', 'register.ts'), 'utf-8')).toBe(FILES['hooks/register.ts']);
    expect(make().status()).toEqual({ installed: true, installedAt: 1_000 });
  });

  it("keeps the user's plugin dirs and other settings", () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ model: 'opus', env: { [PLUGIN_DIRS_ENV]: 'D:\\mine;E:\\other', FOO: '1' } }));
    make().install();
    expect(settings()).toEqual({ model: 'opus', env: { [PLUGIN_DIRS_ENV]: `D:\\mine;E:\\other;${modDir()}`, FOO: '1' } });
  });

  it('is idempotent: a second install neither duplicates the entry nor moves the install time', () => {
    make(FILES, 1_000).install();
    expect(make(FILES, 2_000).install().changed).toBe(false);
    expect(splitPluginDirs(settings().env[PLUGIN_DIRS_ENV], ';')).toEqual([modDir()]);
    expect(make().status().installedAt).toBe(1_000);
  });

  it('throws on an invalid settings.json and writes nothing', () => {
    fs.writeFileSync(settingsPath, '{ broken');
    expect(() => make().install()).toThrow(/not valid JSON/);
    expect(fs.readFileSync(settingsPath, 'utf-8')).toBe('{ broken');
    expect(fs.existsSync(modDir())).toBe(false);
  });

  it('refuses a non-string plugin dirs value instead of overwriting it', () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ env: { [PLUGIN_DIRS_ENV]: 42 } }));
    expect(() => make().install()).toThrow(/is not a string/);
    expect(settings()).toEqual({ env: { [PLUGIN_DIRS_ENV]: 42 } });
  });

  it('uninstall removes only our entry and the mod folder', () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ env: { [PLUGIN_DIRS_ENV]: 'D:\\mine', FOO: '1' } }));
    make().install();
    expect(make().uninstall()).toEqual({ changed: true, path: settingsPath });
    expect(settings()).toEqual({ env: { [PLUGIN_DIRS_ENV]: 'D:\\mine', FOO: '1' } });
    expect(fs.existsSync(path.dirname(modDir()))).toBe(false);
    expect(make().status()).toEqual({ installed: false });
  });

  // No Windows um arquivo aberto impede apagar a pasta (ENOTEMPTY/EBUSY); no Linux e
  // no macOS não, e este teste passa sem exercitar a trava.
  it('uninstall still removes our entry when a file of the mod is held open', () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ env: { [PLUGIN_DIRS_ENV]: 'D:\\mine' } }));
    make().install();
    const fd = fs.openSync(path.join(modDir(), 'hooks', 'register.ts'), 'r');
    try {
      expect(make().uninstall()).toEqual({ changed: true, path: settingsPath });
      expect(settings()).toEqual({ env: { [PLUGIN_DIRS_ENV]: 'D:\\mine' } });
      expect(make().status()).toEqual({ installed: false });
    } finally {
      fs.closeSync(fd);
    }
  });

  it('uninstall restores a settings.json that had no env at all', () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ model: 'opus' }));
    make().install();
    make().uninstall();
    expect(settings()).toEqual({ model: 'opus' });
  });

  it('uninstall without an install changes nothing in settings.json', () => {
    fs.writeFileSync(settingsPath, JSON.stringify({ model: 'opus' }));
    expect(make().uninstall().changed).toBe(false);
    expect(settings()).toEqual({ model: 'opus' });
  });

  it('status is false when the entry exists but the folder is gone, and on an invalid settings.json', () => {
    make().install();
    fs.rmSync(modDir(), { recursive: true, force: true });
    expect(make().status()).toEqual({ installed: false });
    fs.writeFileSync(settingsPath, '{ broken');
    expect(make().status()).toEqual({ installed: false });
  });

  it('refresh rewrites only the files that changed, and only when installed', () => {
    make().refresh();
    expect(fs.existsSync(modDir())).toBe(false);
    make().install();
    const registerPath = path.join(modDir(), 'hooks', 'register.ts');
    const old = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(registerPath, old, old);
    make({ ...FILES, 'hooks/state.ts': 'export const BRIDGE_SCHEMA = 2;\n' }).refresh();
    expect(fs.readFileSync(path.join(modDir(), 'hooks', 'state.ts'), 'utf-8')).toBe('export const BRIDGE_SCHEMA = 2;\n');
    expect(fs.statSync(registerPath).mtimeMs).toBe(old.getTime());
  });

  it('status() does not reread settings.json while it is unchanged', () => {
    class CountingSettings extends ClaudeSettingsFile { reads = 0; read() { this.reads++; return super.read(); } }
    const counting = new CountingSettings(settingsPath);
    const installer = new BridgeModInstaller(claudeDir, counting, { files: FILES, now: () => 1_000, delimiter: ';' });
    installer.install();
    counting.reads = 0;
    expect(installer.status().installed).toBe(true);
    expect(installer.status().installed).toBe(true);
    expect(counting.reads).toBe(1);
    fs.writeFileSync(settingsPath, JSON.stringify({ model: 'opus' }));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(settingsPath, later, later);
    expect(installer.status().installed).toBe(false);
    expect(counting.reads).toBe(2);
  });

  // Pendência do item 25: um erro de leitura passageiro (EBUSY/EPERM) ficava no
  // memo como "não instalado" até o settings.json mudar.
  it('status() does not keep "not installed" from a transient read error', () => {
    class FlakySettings extends ClaudeSettingsFile {
      fail = false;
      read() {
        if (this.fail) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return super.read();
      }
    }
    const flaky = new FlakySettings(settingsPath);
    const installer = new BridgeModInstaller(claudeDir, flaky, { files: FILES, now: () => 1_000, delimiter: ';' });
    installer.install();
    flaky.fail = true;
    expect(installer.status().installed).toBe(false);
    flaky.fail = false;
    expect(installer.status().installed).toBe(true);
  });

  it('status() also follows install.json and the mod folder, not only settings.json', () => {
    const installer = make(FILES, 1_000);
    installer.install();
    expect(installer.status()).toEqual({ installed: true, installedAt: 1_000 });
    const marker = path.join(path.dirname(modDir()), 'install.json');
    fs.writeFileSync(marker, JSON.stringify({ installedAt: 2_000 }));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(marker, later, later);
    expect(installer.status()).toEqual({ installed: true, installedAt: 2_000 });
    fs.rmSync(modDir(), { recursive: true, force: true });
    expect(installer.status()).toEqual({ installed: false });
  });

  // Review Focus 1
  it('matches our entry regardless of case, separators and a trailing separator (Windows rules)', () => {
    const win = () => new BridgeModInstaller(claudeDir, new ClaudeSettingsFile(settingsPath),
      { files: FILES, now: () => 1_000, delimiter: ';', platform: 'win32' });
    for (const variant of [modDir().toUpperCase().replace(/\\/g, '/'), `${modDir()}\\`, `${modDir()}/`]) {
      fs.mkdirSync(path.join(modDir(), '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(modDir(), '.claude-plugin', 'plugin.json'), '{}');
      fs.writeFileSync(settingsPath, JSON.stringify({ env: { [PLUGIN_DIRS_ENV]: variant } }));
      expect(win().status().installed, variant).toBe(true);
      expect(win().install().changed, variant).toBe(false);
      expect(win().uninstall().changed, variant).toBe(true);
      expect(settings(), variant).toEqual({});
    }
  });

  describe('migration from the old mod name', () => {
    const legacyDir = () => path.join(claudeDir, '.vscode-todos-bridge', 'mod', 'claude-todos-bridge');
    const markerPath = () => path.join(path.dirname(modDir()), 'install.json');
    // O que a versão anterior deixou: a pasta com o nome antigo, a entrada no env e a data.
    const plantLegacy = (pluginDirs: string = legacyDir()) => {
      fs.mkdirSync(path.join(legacyDir(), '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(legacyDir(), '.claude-plugin', 'plugin.json'), '{"name":"claude-todos-bridge"}');
      fs.writeFileSync(markerPath(), JSON.stringify({ installedAt: 500 }));
      fs.writeFileSync(settingsPath, JSON.stringify({ model: 'opus', env: { [PLUGIN_DIRS_ENV]: pluginDirs, FOO: '1' } }));
    };

    it('refresh swaps the old entry in place, keeping the other dirs and settings', () => {
      plantLegacy(`D:\\mine;${legacyDir()};E:\\other`);
      make().refresh();
      expect(settings()).toEqual({ model: 'opus', env: { [PLUGIN_DIRS_ENV]: `D:\\mine;${modDir()};E:\\other`, FOO: '1' } });
      expect(fs.readFileSync(path.join(modDir(), 'hooks', 'register.ts'), 'utf-8')).toBe(FILES['hooks/register.ts']);
    });

    it('refresh keeps the original install time', () => {
      plantLegacy();
      make(FILES, 9_000).refresh();
      expect(make().status()).toEqual({ installed: true, installedAt: 500 });
    });

    it('keeps the old folder for sessions still open, and removes it on the next refresh', () => {
      plantLegacy();
      make().refresh();
      expect(fs.existsSync(legacyDir())).toBe(true);
      make().refresh();
      expect(fs.existsSync(legacyDir())).toBe(false);
      expect(fs.existsSync(modDir())).toBe(true);
    });

    it('a second refresh does not rewrite settings.json', () => {
      plantLegacy();
      make().refresh();
      const old = new Date('2026-01-01T00:00:00Z');
      fs.utimesSync(settingsPath, old, old);
      make().refresh();
      expect(fs.statSync(settingsPath).mtimeMs).toBe(old.getTime());
    });

    it('leaves a single entry when both the old and the new one are listed', () => {
      plantLegacy(`${modDir()};D:\\mine;${legacyDir()}`);
      make().refresh();
      expect(splitPluginDirs(settings().env[PLUGIN_DIRS_ENV], ';')).toEqual([modDir(), 'D:\\mine']);
    });

    it('finds the old entry regardless of case and a trailing separator (Windows rules)', () => {
      for (const variant of [legacyDir().toUpperCase().replace(/\\/g, '/'), `${legacyDir()}\\`]) {
        plantLegacy(variant);
        new BridgeModInstaller(claudeDir, new ClaudeSettingsFile(settingsPath),
          { files: FILES, now: () => 1_000, delimiter: ';', platform: 'win32' }).refresh();
        expect(settings().env[PLUGIN_DIRS_ENV], variant).toBe(modDir());
      }
    });

    it('refresh creates nothing when the mod was never installed', () => {
      make().refresh();
      expect(fs.existsSync(settingsPath)).toBe(false);
      expect(fs.existsSync(modDir())).toBe(false);
    });

    it('refresh on an invalid settings.json does not throw and touches nothing', () => {
      plantLegacy();
      fs.writeFileSync(settingsPath, '{ broken');
      expect(() => make().refresh()).not.toThrow();
      expect(fs.readFileSync(settingsPath, 'utf-8')).toBe('{ broken');
      expect(fs.existsSync(legacyDir())).toBe(true);
    });

    it('install replaces the old entry, keeps the install time and reports the change', () => {
      plantLegacy(`D:\\mine;${legacyDir()}`);
      expect(make(FILES, 9_000).install()).toEqual({ changed: true, path: settingsPath });
      expect(settings().env[PLUGIN_DIRS_ENV]).toBe(`D:\\mine;${modDir()}`);
      expect(make().status().installedAt).toBe(500);
    });

    it('uninstall removes the old entry too', () => {
      plantLegacy(`D:\\mine;${legacyDir()};${modDir()}`);
      expect(make().uninstall().changed).toBe(true);
      expect(settings().env[PLUGIN_DIRS_ENV]).toBe('D:\\mine');
      expect(fs.existsSync(path.dirname(modDir()))).toBe(false);
    });
  });

  it('ignores a trailing separator on POSIX too', () => {
    // path.delimiter (':' no POSIX, ';' no Windows): o ':' da letra do drive partiria a entrada ao meio
    const posix = () => new BridgeModInstaller(claudeDir, new ClaudeSettingsFile(settingsPath),
      { files: FILES, now: () => 1_000, delimiter: path.delimiter, platform: 'linux' });
    fs.mkdirSync(path.join(modDir(), '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(modDir(), '.claude-plugin', 'plugin.json'), '{}');
    fs.writeFileSync(settingsPath, JSON.stringify({ env: { [PLUGIN_DIRS_ENV]: `${modDir()}/` } }));
    expect(posix().status().installed).toBe(true);
    expect(posix().install().changed).toBe(false);
  });
});
