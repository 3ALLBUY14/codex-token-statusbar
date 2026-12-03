'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AutostartManager, SHORTCUT_NAME, AUTOSTART_ARGS, initialSettingsView } = require('../src/autostart.cjs');

test('autostart creates and removes Windows Startup shortcut using installer identity', t => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-statusbar-autostart-'));
  t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
  const execPath = path.join(appData, 'CodexTokenStatusbar.exe');
  const shortcuts = new Map();
  const fakeShell = {
    writeShortcutLink(targetPath, operation, options) {
      assert.equal(operation, 'replace');
      fs.writeFileSync(targetPath, JSON.stringify(options), 'utf8');
      shortcuts.set(targetPath, options);
      return true;
    },
    readShortcutLink(targetPath) {
      return shortcuts.get(targetPath);
    },
  };

  const manager = new AutostartManager({ platform: 'win32', appData, execPath, shell: fakeShell });
  assert.equal(manager.supported, true);
  assert.equal(path.basename(manager.shortcutPath), SHORTCUT_NAME);
  assert.deepEqual(manager.status(), { supported: true, enabled: false, matchesCurrent: false });

  const enabled = manager.setEnabled(true);
  assert.deepEqual(enabled, { supported: true, enabled: true, matchesCurrent: true });
  assert.equal(fs.existsSync(manager.shortcutPath), true);
  assert.equal(shortcuts.get(manager.shortcutPath).args, AUTOSTART_ARGS);
  assert.equal(shortcuts.get(manager.shortcutPath).target, execPath);

  const otherPathManager = new AutostartManager({
    platform: 'win32',
    appData,
    execPath: path.join(appData, 'portable', 'CodexTokenStatusbar.exe'),
    shell: fakeShell,
  });
  assert.deepEqual(otherPathManager.status(), { supported: true, enabled: true, matchesCurrent: false });

  const disabled = manager.setEnabled(false);
  assert.deepEqual(disabled, { supported: true, enabled: false, matchesCurrent: false });
  assert.equal(fs.existsSync(manager.shortcutPath), false);
});

test('autostart mock mode never touches disk and non-windows reports unsupported', () => {
  const mocked = new AutostartManager({ platform: 'linux', appData: '', mock: true });
  assert.deepEqual(mocked.status(), { supported: true, enabled: false, matchesCurrent: true });
  assert.deepEqual(mocked.setEnabled(true), { supported: true, enabled: true, matchesCurrent: true });

  const unsupported = new AutostartManager({ platform: 'linux', appData: '' });
  assert.deepEqual(unsupported.status(), { supported: false, enabled: false, matchesCurrent: false });
  assert.throws(() => unsupported.setEnabled(true), { code: 'UNSUPPORTED' });
});

test('initialSettingsView opens settings on manual launch and stays silent on autostart or test modes', () => {
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe']), 'default');
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe', '--autostart']), null);
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe', '--silent']), null);
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe', '--quit']), null);
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe', '--updates']), 'updates');
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe'], { isNotification: true }), 'updates');
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe'], { smoke: true }), null);
  assert.equal(initialSettingsView(['CodexTokenStatusbar.exe'], { demo: true }), null);
});
