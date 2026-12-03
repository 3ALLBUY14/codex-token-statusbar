'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SHORTCUT_NAME = 'CodexTokenStatusbar.lnk';
const AUTOSTART_ARGS = '--autostart';

function defaultStartupDirectory(appData) {
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

class AutostartManager {
  constructor({
    platform = process.platform,
    appData = process.env.APPDATA || '',
    execPath = process.execPath,
    shell = null,
    fsModule = fs,
    mock = false,
    initialEnabled = false,
  } = {}) {
    this.platform = platform;
    this.appData = appData;
    this.execPath = execPath;
    this.shell = shell;
    this.fs = fsModule;
    this.mock = Boolean(mock);
    this.mockEnabled = Boolean(initialEnabled);
  }

  get supported() {
    return this.mock || (this.platform === 'win32' && Boolean(this.appData) && Boolean(this.shell?.writeShortcutLink));
  }

  get shortcutPath() {
    if (!this.appData) return null;
    return path.join(defaultStartupDirectory(this.appData), SHORTCUT_NAME);
  }

  status() {
    if (this.mock) return { supported: true, enabled: this.mockEnabled, matchesCurrent: true };
    if (!this.supported || !this.shortcutPath) return { supported: false, enabled: false, matchesCurrent: false };
    if (!this.fs.existsSync(this.shortcutPath)) return { supported: true, enabled: false, matchesCurrent: false };
    try {
      const link = this.shell.readShortcutLink(this.shortcutPath);
      const target = typeof link?.target === 'string' ? link.target : '';
      const matchesCurrent = Boolean(target && path.resolve(target).toLowerCase() === path.resolve(this.execPath).toLowerCase());
      return { supported: true, enabled: true, matchesCurrent };
    } catch {
      return { supported: true, enabled: true, matchesCurrent: false };
    }
  }

  setEnabled(enabled) {
    const want = enabled === true;
    if (this.mock) {
      this.mockEnabled = want;
      return this.status();
    }
    if (!this.supported || !this.shortcutPath) {
      throw Object.assign(new Error('当前环境不支持配置开机自启动。'), { code: 'UNSUPPORTED' });
    }
    if (want) {
      this.fs.mkdirSync(path.dirname(this.shortcutPath), { recursive: true });
      const ok = this.shell.writeShortcutLink(this.shortcutPath, 'replace', {
        target: this.execPath,
        args: AUTOSTART_ARGS,
        cwd: path.dirname(this.execPath),
        description: 'Codex Token 状态条',
      });
      if (!ok) {
        throw Object.assign(new Error('无法创建开机启动快捷方式。'), { code: 'EIO' });
      }
    } else {
      try {
        this.fs.unlinkSync(this.shortcutPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return this.status();
  }
}

function initialSettingsView(argv, { smoke = false, demo = false, isNotification = false } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (smoke || demo) return null;
  if (isNotification || args.includes('--updates')) return 'updates';
  if (args.includes(AUTOSTART_ARGS) || args.includes('--silent') || args.includes('--quit')) return null;
  return 'default';
}

module.exports = { AutostartManager, SHORTCUT_NAME, AUTOSTART_ARGS, initialSettingsView };
