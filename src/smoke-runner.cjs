'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SettingsStore } = require('./settings.cjs');
const { contextStatus } = require('./metrics.cjs');
const { displayPosition } = require('./display-position.cjs');

function demoState({ settings, currentPositionSettings, appIconName, displayVersion, autostart }) {
  const toolRecords = Array.from({ length: 17 }, (_, i) => ({
    sequence: i + 1, type: i < 11 ? 'CommandExecution' : 'FileChange', label: i < 11 ? '命令执行' : '文件修改',
    status: i === 5 ? 'failed' : 'completed', timestamp: '2026-10-05T08:00:00Z',
    durationMs: i < 9 ? i === 0 ? 3000 : 1000 : i >= 11 && i < 14 ? 1000 : null,
    exitCode: i < 11 ? i === 5 ? 1 : 0 : null,
  }));
  const turnRecords = [
    { sequence: 1, type: 'CommandExecution', label: '命令执行', status: 'failed', timestamp: '2026-10-05T08:00:00Z', durationMs: 2800, exitCode: 1 },
    { sequence: 2, type: 'CommandExecution', label: '命令执行', status: 'completed', timestamp: '2026-10-05T08:00:00Z', durationMs: 0, exitCode: 0 },
    { sequence: 3, type: 'FileChange', label: '文件修改', status: 'completed', timestamp: '2026-10-05T08:00:00Z', durationMs: null, exitCode: null },
  ];
  return {
    settings: { ...settings.value, ...currentPositionSettings() }, dark: true, appIconName,
    selection: { mode: 'following', connected: true, threadId: '00000000-0000-0000-0000-000000000001', routeCount: 1, title: 'Codex Token 状态条 · 演示聊天', source: 'desktop-navigation' },
    health: { fileCount: 6, sessionCount: 4, indexing: false, truncated: false, readErrors: 0 },
    quota: { source: 'sample', plan: 'plus', recordedAt: Date.now(), windows: [
      { minutes: 300, percent: 82, reset: Date.now() + 73 * 60 * 1000 },
      { minutes: 10080, percent: 25, reset: Date.now() + 4 * 86400000 },
    ] },
    session: {
      threadId: '00000000-0000-0000-0000-000000000001', model: 'Codex', hasUsage: true, active: false, updatedAt: new Date().toISOString(),
      totals: { input_tokens: 1820000, cached_input_tokens: 1430000, output_tokens: 24000, reasoning_output_tokens: 8500, total_tokens: 1844000 },
      context: { used: 114400, capacity: 258400, percent: 44.2724, ...contextStatus(44.2724, 258400), exceeded: false, parts: { uncached: 36400, cached: 75600, output: 1600, reasoning: 800 } }, cacheHitPercent: 78.57,
      toolUsage: { total: 17, failed: 1, durationMs: 14000, timed: 12, records: toolRecords, byType: [{ type: 'CommandExecution', label: '命令执行', total: 11, failed: 1, durationMs: 11000, timed: 9 }, { type: 'FileChange', label: '文件修改', total: 6, failed: 0, durationMs: 3000, timed: 3 }] },
      turnToolUsage: { total: 3, failed: 1, durationMs: 2800, timed: 2, records: turnRecords, byType: [{ type: 'CommandExecution', label: '命令执行', total: 2, failed: 1, durationMs: 2800, timed: 2 }, { type: 'FileChange', label: '文件修改', total: 1, failed: 0, durationMs: 0, timed: 0 }] }, turnRequests: 2,
      turnTokens: { input_tokens: 85000, output_tokens: 1420, total_tokens: 86420 }, turnCount: 12,
      lastTurn: { speed: { tokensPerSecond: 28.4, excludesFirstToken: true, includesToolTime: true }, durationMs: 52000, firstTokenMs: 2000, tokens: { output_tokens: 1420, total_tokens: 86420 }, status: 'completed', completedAt: new Date().toISOString() },
    },
    today: { day: new Date().toLocaleDateString('sv-SE'), usage: { total_tokens: 6280000 }, partial: false }, sessions: [],
    runtime: { version: displayVersion, watcherRunning: true, watcherHealthy: true, watcherLastSampleAt: Date.now(), watcherError: null, codexForeground: true, overlayVisible: true, manuallyHidden: false, autostart: autostart?.status() ?? { supported: true, enabled: false, matchesCurrent: true }, testMode: true },
  };
}

async function smokeDocking(ctx) {
  const { screen, settings, overlay, getSettingsWindow, publish, positionOverlay, artifactDirectory, getVars, setVars } = ctx;
  const settingsWindow = getSettingsWindow();
  const saved = { value: settings.value, ...getVars() };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    const work = screen.getPrimaryDisplay().workArea;
    const lastHost = { x: work.x, y: work.y, width: Math.min(950, work.width), height: Math.min(740, work.height) };
    const composerSample = { handle: 123, at: Date.now(), host: { ...lastHost }, rect: { x: lastHost.x + 30, y: lastHost.y + lastHost.height - 120, width: lastHost.width - 60, height: 105 } };
    setVars({ lastHost, hostVisible: true, hostHandle: 123, manuallyHidden: false, composerSample });
    settings.update({ dockToComposer: true, dockTarget: 'composer', scale: 1, alwaysVisible: true, showSpeed: true, showContext: true, showSession: true, showTurn: false, showToday: false, showCache: false, showTools: false, hideLabels: true });
    publish(); positionOverlay(); await wait(500);
    const initial = overlay.getBounds();
    if (!overlay.isVisible() || getVars().dockStatus !== 'above' || initial.y + initial.height > composerSample.rect.y) throw new Error('Composer docking overlapped input');
    const controls = await settingsWindow.webContents.executeJavaScript("document.querySelector('[data-setting=dockToComposer]').checked && ['placement','allowDrag','offsetX','offsetY','alwaysVisible'].every(k => document.querySelector('[data-setting='+k+']').disabled)");
    if (!controls) throw new Error('Composer controls did not reflect docking mode');
    const alignments = {};
    for (const alignment of ['left', 'center', 'right']) {
      composerSample.at = Date.now();
      await settingsWindow.webContents.executeJavaScript(`(() => { const input = document.getElementById('composer-alignment'); input.value = '${alignment}'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      for (let attempt = 0; settings.value.composerAlignment !== alignment && attempt < 30; attempt++) await wait(50);
      if (settings.value.composerAlignment !== alignment || new SettingsStore(path.dirname(settings.filename)).value.composerAlignment !== alignment) throw new Error('Composer alignment did not persist');
      const samples = [];
      for (const open of [false, true]) {
        await overlay.webContents.executeJavaScript(`(() => { const button = document.querySelector('[data-action=details]'); if (button.getAttribute('aria-expanded') !== '${open}') button.click(); })()`);
        let match = false;
        for (let attempt = 0; attempt < 30; attempt++) {
          await wait(50);
          const bar = await overlay.webContents.executeJavaScript("(() => { const r=document.getElementById('bar').getBoundingClientRect(); return {x:r.x,width:r.width}; })()");
          const win = overlay.getBounds(), input = composerSample.rect;
          const actual = win.x + bar.x + (alignment === 'center' ? bar.width / 2 : alignment === 'right' ? bar.width : 0);
          const expected = input.x + (alignment === 'center' ? input.width / 2 : alignment === 'right' ? input.width - 8 : 8);
          if (Math.abs(actual - expected) <= 2) { match = true; samples.push({ open, error: Math.round((actual - expected) * 100) / 100 }); break; }
        }
        if (!match) throw new Error('Visible composer bar failed ' + alignment + ' alignment, open=' + open);
      }
      alignments[alignment] = samples;
    }
    const loaded = new Promise(resolve => settingsWindow.webContents.once('did-finish-load', resolve));
    settingsWindow.webContents.reload(); await loaded; await wait(250);
    const restoredAlignment = await settingsWindow.webContents.executeJavaScript("document.getElementById('composer-alignment').value === 'right' && !document.getElementById('composer-alignment').disabled");
    if (!restoredAlignment) throw new Error('Composer alignment did not restore after reloading settings');
    const titlebarChecks = [];
    setVars({ composerSample: null }); positionOverlay(); await wait(150);
    if (overlay.isVisible()) throw new Error('Missing dock region should hide before recovery');
    overlay.webContents.setBackgroundThrottling(true);
    settings.update({ scale: 1.5 });
    await settingsWindow.webContents.executeJavaScript("(() => { const input=document.getElementById('dock-target'); input.value='titlebar'; input.dispatchEvent(new Event('change',{bubbles:true})); })()");
    for (let attempt = 0; settings.value.dockTarget !== 'titlebar' && attempt < 30; attempt++) await wait(50);
    if (settings.value.dockTarget !== 'titlebar' || new SettingsStore(path.dirname(settings.filename)).value.dockTarget !== 'titlebar') throw new Error('Titlebar target did not persist');
    const tbSample = { handle: 123, target: 'titlebar', at: Date.now(), host: { ...lastHost }, rect: { x: lastHost.x + 260, y: lastHost.y + 4, width: lastHost.width - 420, height: 36 } };
    setVars({ composerSample: tbSample });
    publish(); positionOverlay();
    for (let attempt = 0; !overlay.isVisible() && attempt < 40; attempt++) await wait(50);
    const hiddenRegionRecovered = overlay.isVisible();
    if (!hiddenRegionRecovered) throw new Error('Hidden docked renderer failed to remeasure the new titlebar region');
    overlay.webContents.setBackgroundThrottling(false);
    for (const alignment of ['left', 'center', 'right']) {
      settings.update({ composerAlignment: alignment }); tbSample.at = Date.now(); publish(); positionOverlay();
      for (const open of [false, true]) {
        await overlay.webContents.executeJavaScript(`(() => { const button = document.querySelector('[data-action=details]'); if (button.getAttribute('aria-expanded') !== '${open}') button.click(); })()`);
        let passed = false;
        for (let attempt = 0; attempt < 30; attempt++) {
          await wait(50);
          const layout = await overlay.webContents.executeJavaScript("(() => { const b=document.getElementById('bar').getBoundingClientRect(), d=document.getElementById('details').getBoundingClientRect(); return {x:b.x,y:b.y,width:b.width,height:b.height,zoom:Number(document.body.style.zoom),detailsBelow:d.top>=b.bottom,bottom:document.getElementById('shell').classList.contains('bottom')}; })()");
          const win = overlay.getBounds(), area = tbSample.rect;
          const actual = win.x + layout.x + (alignment === 'center' ? layout.width / 2 : alignment === 'right' ? layout.width : 0);
          const expected = area.x + (alignment === 'center' ? area.width / 2 : alignment === 'right' ? area.width - 8 * layout.zoom : 8 * layout.zoom);
          if (overlay.isVisible() && getVars().dockStatus === 'titlebar' && Math.abs(actual - expected) <= 2 && win.y + layout.y >= area.y && win.y + layout.y + layout.height <= area.y + area.height && !layout.bottom && (!open || layout.detailsBelow)) { titlebarChecks.push({ alignment, open, height: layout.height, zoom: layout.zoom }); passed = true; break; }
        }
        if (!passed) throw new Error('Titlebar fit/alignment/downward details failed: ' + alignment + ' open=' + open);
      }
    }
    await settingsWindow.webContents.executeJavaScript("document.getElementById('tab-position').click(); document.getElementById('composer-alignment').scrollIntoView({block:'center'});");
    if (settingsWindow.isMinimized()) settingsWindow.restore(); settingsWindow.showInactive(); await wait(200);
    fs.writeFileSync(path.join(artifactDirectory, 'composer-alignment-settings.png'), (await settingsWindow.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    tbSample.at = Date.now() - 4000; positionOverlay();
    if (overlay.isVisible()) throw new Error('Stale composer kept an overlay visible');
    tbSample.at = Date.now(); positionOverlay();
    if (!overlay.isVisible()) throw new Error('Fresh composer did not recover');
    setVars({ hostVisible: false }); positionOverlay();
    if (overlay.isVisible()) throw new Error('Docked bar leaked over another application');
    setVars({ hostVisible: true, composerSample: null }); positionOverlay();
    if (overlay.isVisible()) throw new Error('Missing composer reused previous position');
    return { avoidsInput: true, controls: true, alignments, restoredAlignment, titlebarChecks, hiddenRegionRecovered, staleHidden: true, freshRecovered: true, otherAppHidden: true, missingInputHidden: true };
  } finally {
    overlay.webContents.setBackgroundThrottling(false);
    settings.update(saved.value);
    setVars({ lastHost: saved.lastHost, hostVisible: saved.hostVisible, hostHandle: saved.hostHandle, composerSample: saved.composerSample, overlaySize: saved.overlaySize, manuallyHidden: saved.manuallyHidden });
    publish(); positionOverlay();
  }
}

async function runSmokeCheck(ctx) {
  const { app, screen, settings, autostart, overlay, openSettings, getSettingsWindow, publish, positionOverlay, currentDisplay, currentPositionSettings, makeDemoState, artifactDirectory, displayVersion, ipc, getLatest, setPreviewFixture, setFixtures, getVars, setVars } = ctx;
  await new Promise(resolve => setTimeout(resolve, 2500));
  fs.mkdirSync(artifactDirectory, { recursive: true });
  settings.update({ showTurn: true, showToday: true });
  setPreviewFixture(true);
  overlay.webContents.send('statusbar:snapshot', makeDemoState());
  overlay.showInactive();
  await new Promise(resolve => setTimeout(resolve, 500));
  const bar = await overlay.webContents.capturePage();
  fs.writeFileSync(path.join(artifactDirectory, 'statusbar.png'), bar.toPNG());
  await overlay.webContents.executeJavaScript("(() => {const b=document.querySelector('[data-action=details]');if(b.getAttribute('aria-expanded')!=='true')b.click();})()");
  await new Promise(resolve => setTimeout(resolve, 500));
  const expanded = await overlay.webContents.capturePage();
  fs.writeFileSync(path.join(artifactDirectory, 'details.png'), expanded.toPNG());
  openSettings();
  const settingsWindow = getSettingsWindow();
  await new Promise(resolve => settingsWindow.webContents.once('did-finish-load', resolve));
  settingsWindow.webContents.send('statusbar:snapshot', makeDemoState());
  await new Promise(resolve => setTimeout(resolve, 2000));
  const settingsLayout = await settingsWindow.webContents.executeJavaScript(`({ ready: document.readyState, text: document.body.innerText, controls: document.querySelectorAll('[data-setting]').length, hasAutostart: Boolean(document.getElementById('autostart')), connection: document.getElementById('connection').textContent, diagnosticVersion: document.getElementById('diag-version').textContent })`);
  if (settingsLayout.ready !== 'complete' || settingsLayout.controls !== 26 || !settingsLayout.hasAutostart || !settingsLayout.connection.includes('已连接') || settingsLayout.diagnosticVersion !== displayVersion) throw new Error('Settings did not render correctly: ' + JSON.stringify(settingsLayout));
  const captionLayout = await settingsWindow.webContents.executeJavaScript(`(() => {
    const overlay = navigator.windowControlsOverlay;
    const caption = document.querySelector('.settings-caption');
    const icon = document.getElementById('settings-app-icon');
    return overlay?.visible && caption.offsetWidth <= overlay.getTitlebarAreaRect().width + 1 &&
      getComputedStyle(caption).appRegion === 'drag' && icon.complete && icon.naturalWidth > 0;
  })()`);
  if (!captionLayout) throw new Error('Settings caption or app icon did not render correctly');
  await settingsWindow.webContents.executeJavaScript("document.getElementById('tab-position').click(); document.getElementById('autostart').click();");
  await new Promise(resolve => setTimeout(resolve, 200));
  if (!autostart.status().enabled) throw new Error('Autostart toggle did not update state');
  await settingsWindow.webContents.executeJavaScript("document.getElementById('autostart').click(); document.getElementById('tab-display').click();");
  await new Promise(resolve => setTimeout(resolve, 200));
  if (autostart.status().enabled) throw new Error('Autostart toggle did not disable state');

  const opacityCheck = await require('../test/smoke/smoke-opacity.cjs').checkOpacity({ overlay, settingsWindow, settings, publish, artifactDirectory });
  const settingsUx = await require('../test/smoke/settings-ux-smoke.cjs').checkSettingsUx({ win: settingsWindow, overlay, settings, publish, artifactDirectory });
  const toolDetails = await settingsWindow.webContents.executeJavaScript(`(() => {
    document.getElementById('open-tool-details').click();
    const list = document.getElementById('settings-tool-records');
    const sessionCount = list.children.length;
    const scope = document.getElementById('tool-scope');
    scope.value = 'turn'; scope.dispatchEvent(new Event('change', { bubbles: true }));
    const turnCount = list.children.length;
    const failed = document.getElementById('tool-failed-only');
    failed.checked = true; failed.dispatchEvent(new Event('change', { bubbles: true }));
    const failedCount = list.children.length;
    const failedStatus = list.innerText.includes('退出码 1') && list.innerText.includes('失败');
    failed.checked = false; failed.dispatchEvent(new Event('change', { bubbles: true }));
    const unknownDuration = list.innerText.includes('未记录') && list.innerText.includes('0.0s');
    scope.value = 'session'; scope.dispatchEvent(new Event('change', { bubbles: true }));
    return { expanded: !document.getElementById('pane-tools').hidden && document.getElementById('tool-details').tagName === 'DIV', sessionCount, turnCount, failedCount, failedStatus, unknownDuration };
  })()`);
  if (!toolDetails.expanded || toolDetails.sessionCount !== 17 || toolDetails.turnCount !== 3 || toolDetails.failedCount !== 1 || !toolDetails.failedStatus || !toolDetails.unknownDuration) throw new Error('Settings tool details failed: ' + JSON.stringify(toolDetails));
  const emptyToolState = makeDemoState();
  emptyToolState.selection = { ...emptyToolState.selection, mode: 'empty', threadId: null, title: null };
  emptyToolState.session = null;
  setFixtures(emptyToolState); publish();
  await new Promise(resolve => setTimeout(resolve, 200));
  let emptyState;
  for (let attempt = 0; attempt < 30; attempt++) {
    emptyState = await settingsWindow.webContents.executeJavaScript("({ records: document.getElementById('settings-tool-records').children.length, groups: document.getElementById('settings-tool-groups').children.length, emptyLabel: document.getElementById('tool-chat').textContent.includes('暂无聊天') })");
    if (emptyState.records === 0 && emptyState.groups === 0 && emptyState.emptyLabel) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  toolDetails.emptyCleared = emptyState.records === 0 && emptyState.groups === 0 && emptyState.emptyLabel;
  if (!toolDetails.emptyCleared) throw new Error('Previous tool records remained on an empty chat: ' + JSON.stringify(emptyState));
  setFixtures(null); publish();
  await new Promise(resolve => setTimeout(resolve, 200));
  await settingsWindow.webContents.executeJavaScript('document.getElementById("tab-display").click()');
  await new Promise(resolve => setTimeout(resolve, 150));
  fs.writeFileSync(path.join(artifactDirectory, 'settings.png'), (await settingsWindow.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
  const settingsFeatures = await require('../test/smoke/settings-smoke.cjs').checkSettingsFeatures({ win: settingsWindow, overlay, state: makeDemoState(), settings, setFixture: value => { setFixtures(value); publish(); }, artifactDirectory });
  const usageCheck = await require('../test/smoke/smoke-usage.cjs').checkUsage({
    overlay, win: settingsWindow, settings, state: makeDemoState(), artifactDirectory,
    setFixture(value, records = null) { setFixtures(value, records); publish(); },
  });
  await settingsWindow.webContents.executeJavaScript('document.getElementById("tab-diagnostics").click()');
  const settingsScroll = [];
  const settingsTypography = [];
  for (const size of [{ width: 560, height: 720 }, { width: 460, height: 500 }]) {
    settingsWindow.setSize(size.width, size.height);
    settingsWindow.focus();
    settingsWindow.webContents.focus();
    await settingsWindow.webContents.capturePage(undefined, { stayAwake: true });
    let viewport;
    for (let attempt = 0; attempt < 16; attempt++) {
      viewport = await settingsWindow.webContents.executeJavaScript('({ width: innerWidth, height: innerHeight })');
      if (Math.abs(viewport.width - size.width) <= 1 && Math.abs(viewport.height - size.height) <= 1) break;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    if (Math.abs(viewport.width - size.width) > 1 || Math.abs(viewport.height - size.height) > 1) {
      throw new Error('Settings viewport failed to resize: ' + JSON.stringify({ size, viewport }));
    }
    const wheelPoint = await settingsWindow.webContents.executeJavaScript(`(() => {
      const scroll = document.getElementById('settings-scroll');
      scroll.scrollTop = 0;
      scroll.focus({ preventScroll: true });
      const bounds = scroll.getBoundingClientRect();
      return { x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height / 2) };
    })()`);
    await new Promise(resolve => setTimeout(resolve, 200));
    settingsWindow.webContents.sendInputEvent({ type: 'mouseWheel', ...wheelPoint, deltaY: -550, deltaX: 0, canScroll: true });
    await new Promise(resolve => setTimeout(resolve, 400));
    const wheel = await settingsWindow.webContents.executeJavaScript('document.getElementById("settings-scroll").scrollTop');
    settingsWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'End', modifiers: ['control'] });
    settingsWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'End', modifiers: ['control'] });
    await new Promise(resolve => setTimeout(resolve, 400));
    const bottom = await settingsWindow.webContents.executeJavaScript(`(() => {
      const scroll = document.getElementById('settings-scroll');
      const links = document.querySelector('.settings-links');
      const footer = document.querySelector('.settings-actions').getBoundingClientRect();
      const quit = document.getElementById('quit').getBoundingClientRect();
      const scrollBottom = scroll.getBoundingClientRect().bottom;
      return { scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
        captionPinned: Math.abs(document.querySelector('.settings-titlebar').getBoundingClientRect().top) < 1,
        linksInScroll: Boolean(links && scroll.contains(links)),
        quitOnLeft: quit.left < footer.left + 1,
        actionsVisible: quit.bottom <= innerHeight + 1 && footer.bottom <= innerHeight + 1 && Math.abs(footer.top - scrollBottom) < 2,
        footerBounds: { top: footer.top, bottom: footer.bottom, scrollBottom, viewport: innerHeight } };
    })()`);
    settingsScroll.push({ size, wheel, ...bottom });
    if (bottom.scrollHeight > bottom.clientHeight && wheel <= 0 || !bottom.captionPinned || !bottom.linksInScroll || !bottom.quitOnLeft || !bottom.actionsVisible || bottom.scrollHeight - bottom.clientHeight - bottom.scrollTop > 2) throw new Error('Settings scrolling failed: ' + JSON.stringify(settingsScroll.at(-1)));
    const typography = await settingsWindow.webContents.executeJavaScript(`(() => {
      const status = document.getElementById('diag-window');
      const original = status.textContent;
      status.textContent = '助手正常，Codex 不在前台或已最小化；切回窗口后自动跟随';
      const rows = [...document.querySelectorAll('.diagnostic-rows > div')];
      const values = rows.map(row => row.querySelector('strong').getBoundingClientRect());
      const fits = rows.every(row => {
        const label = row.querySelector('span').getBoundingClientRect();
        const value = row.querySelector('strong').getBoundingClientRect();
        return label.height < 28 && value.left >= label.right + 10 && value.right <= row.getBoundingClientRect().right + 1 && row.scrollWidth <= row.clientWidth + 1;
      });
      const scroll = document.getElementById('settings-scroll');
      const result = { fits, valuesAligned: values.every(value => Math.abs(value.left - values[0].left) < 1), pageFits: scroll.scrollWidth <= scroll.clientWidth, longStatusLines: status.getBoundingClientRect().height / parseFloat(getComputedStyle(status).lineHeight) };
      status.textContent = original;
      return result;
    })()`);
    settingsTypography.push({ size, ...typography });
    if (!typography.fits || !typography.valuesAligned || !typography.pageFits) throw new Error('Settings text overlaps or overflows: ' + JSON.stringify(settingsTypography.at(-1)));
    fs.writeFileSync(path.join(artifactDirectory, 'settings-bottom-' + size.width + '.png'), (await settingsWindow.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    const toolsFit = await settingsWindow.webContents.executeJavaScript(`(() => {
      document.getElementById('tab-tools').click();
      const details = document.getElementById('tool-classification'); details.open = true;
      document.getElementById('tool-details-heading').scrollIntoView();
      const table = document.querySelector('.tool-table-wrap');
      const records = document.getElementById('settings-tool-records');
      const scroll = document.getElementById('settings-scroll');
      return { pageFits: scroll.scrollWidth <= scroll.clientWidth, tableFits: table.scrollWidth <= table.clientWidth + 1, recordsFit: records.scrollWidth <= records.clientWidth + 1 };
    })()`);
    if (!toolsFit.pageFits || !toolsFit.tableFits || !toolsFit.recordsFit) throw new Error('Settings tool details overflow: ' + JSON.stringify(toolsFit));
    toolDetails[size.width] = toolsFit;
    await settingsWindow.webContents.executeJavaScript('document.getElementById("tool-classification").open = false');
    await new Promise(resolve => setTimeout(resolve, 150));
    fs.writeFileSync(path.join(artifactDirectory, 'settings-tools-' + size.width + '.png'), (await settingsWindow.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    await settingsWindow.webContents.executeJavaScript(`(() => {
      document.getElementById('tab-diagnostics').click();
      const scroll = document.getElementById('settings-scroll');
      scroll.scrollTop = scroll.scrollHeight;
    })()`);
  }
  fs.writeFileSync(path.join(artifactDirectory, 'settings-bottom.png'), (await settingsWindow.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
  const previousSettings = { ...settings.value };
  await settingsWindow.webContents.executeJavaScript(`const input = document.getElementById('offsetX'); input.value = '40'; input.dispatchEvent(new Event('change', { bubbles: true }));`);
  await settingsWindow.webContents.executeJavaScript("const toggle = document.querySelector('[data-setting=hideLabels]'); if (!toggle.checked) toggle.click();");
  await new Promise(resolve => setTimeout(resolve, 300));
  const savedStatus = await settingsWindow.webContents.executeJavaScript("document.getElementById('save-status').textContent");
  const reloadedSettings = new SettingsStore(app.getPath('userData'));
  const reloadedPosition = displayPosition(reloadedSettings.value, currentDisplay(), screen.getAllDisplays());
  if (savedStatus !== '已保存' || currentPositionSettings().offsetX !== 40 || reloadedPosition.offsetX !== 40 || !reloadedPosition.remembered) throw new Error('Settings UI did not persist the display position: ' + savedStatus);
  const hiddenText = await overlay.webContents.executeJavaScript(`(() => { document.getElementById('detail-tokens').querySelector('summary').click(); const result = { labelsHidden: [...document.querySelectorAll('.statusbar .k, .statusbar .route')].every(element => getComputedStyle(element).display === 'none'), valuesVisible: document.getElementById('speed').getBoundingClientRect().width > 0 && document.getElementById('speed').textContent.includes('28.4'), buttonsVisible: document.querySelector('[data-action=details]').getBoundingClientRect().width > 0 && document.querySelector('[data-action=settings]').getBoundingClientRect().width > 0, detailsReadable: document.getElementById('details').innerText.includes('输入 Token') && document.getElementById('tools-detail').innerText.includes('17 次') }; document.getElementById('detail-tokens').querySelector('summary').click(); return result; })()`);
  if (!reloadedSettings.value.hideLabels || Object.values(hiddenText).some(value => !value)) throw new Error('Hidden text setting failed: ' + JSON.stringify(hiddenText));
  const longDetails = makeDemoState();
  longDetails.session.totals = { ...longDetails.session.totals, input_tokens: 339556220, total_tokens: 339580220 };
  longDetails.selection.title = '验证隐藏文字及窄窗口下的长聊天标题显示，明细标题应自动换行且不会遮挡统计内容。'.repeat(3);
  longDetails.session.turnToolUsage = { total: 45, failed: 0, timed: 30, durationMs: 111600, byType: [{ type: 'CommandExecution', label: '命令执行', total: 45, failed: 0, timed: 30, durationMs: 111600 }] };
  longDetails.session.toolUsage = { total: 211, failed: 16, timed: 151, durationMs: 499000, byType: [{ type: 'CommandExecution', label: '命令执行', total: 211, failed: 16, timed: 151, durationMs: 499000 }] };
  setFixtures(longDetails);
  publish();
  await new Promise(resolve => setTimeout(resolve, 400));
  const longTotal = await overlay.webContents.executeJavaScript("(() => { const total = document.getElementById('total-detail'); return { displayed: total.textContent, tooltip: total.title }; })()");
  if (longTotal.displayed !== '339.58M' || longTotal.tooltip !== '339,580,220 Token') throw new Error('Overview large total lost its compact label or exact value: ' + JSON.stringify(longTotal));
  const longDetailLayout = await overlay.webContents.executeJavaScript(`(() => { const panel = document.getElementById('details'); const body = document.getElementById('detail-body'); const footer = document.querySelector('.detail-footer').getBoundingClientRect(); const label = document.getElementById('turn-tools-label'); const row = label.parentElement; const title = document.getElementById('chat-title'); return { labelWidth: label.getBoundingClientRect().width, labelHeight: label.getBoundingClientRect().height, valueWidth: document.getElementById('turn-tools-detail').getBoundingClientRect().width, rowHeight: row.getBoundingClientRect().height, shellFits: document.getElementById('shell').getBoundingClientRect().height <= document.documentElement.clientHeight + 2, titleFits: !title.hidden && title.scrollWidth <= title.clientWidth + 1 && panel.scrollWidth <= panel.clientWidth + 1, panelScrollable: body.scrollHeight > body.clientHeight, footerPinned: footer.bottom <= panel.getBoundingClientRect().bottom + 1 }; })()`);
  if (longDetailLayout.labelWidth < 70 || longDetailLayout.labelHeight > 40 || !longDetailLayout.shellFits || !longDetailLayout.titleFits || !longDetailLayout.footerPinned) throw new Error('Long details do not fit with hidden bar labels: ' + JSON.stringify(longDetailLayout));
  fs.writeFileSync(path.join(artifactDirectory, 'hidden-details.png'), (await overlay.webContents.capturePage()).toPNG());
  setFixtures(null);
  const loaded = new Promise(resolve => settingsWindow.webContents.once('did-finish-load', resolve));
  settingsWindow.webContents.reload();
  await loaded;
  await new Promise(resolve => setTimeout(resolve, 300));
  const restoredControl = await settingsWindow.webContents.executeJavaScript("document.getElementById('offsetX').value");
  if (restoredControl !== '40') throw new Error('Settings UI did not restore the saved value');
  if (!await settingsWindow.webContents.executeJavaScript("document.querySelector('[data-setting=hideLabels]').checked")) throw new Error('Hidden text checkbox did not restore');
  settings.update(previousSettings);
  publish();
  await new Promise(resolve => setTimeout(resolve, 300));
  const layout = await overlay.webContents.executeJavaScript(`({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight, overflow: document.querySelector('.zu-main').scrollWidth > document.querySelector('.zu-main').clientWidth, bodyText: document.body.innerText, panels: document.querySelectorAll('.panel.open').length })`);
  if (layout.overflow || !layout.bodyText.includes('28.4') || layout.panels !== 1) throw new Error('Statusbar did not render correctly');
  const previousHost = getVars().lastHost;
  settings.update({ showSpeed: true, showContext: true, showTtft: true, showSession: true, showTurn: true, showToday: true, showCache: true, showTools: true, metricOrder: ['ttft', 'speed', 'context'], scale: 1.5 });
  publish();
  setVars({ lastHost: { ...screen.getPrimaryDisplay().workArea, width: 350 } });
  positionOverlay();
  await new Promise(resolve => setTimeout(resolve, 600));
  const narrow = await overlay.webContents.executeJavaScript(`(() => {
    const visible = document.querySelectorAll('.metric:not([hidden]):not(.overflowed)');
    return { compact: document.getElementById('shell').classList.contains('compact'),
      hidden: document.querySelectorAll('.metric.overflowed').length,
      extraHidden: document.querySelectorAll('.metric.overflowed[data-metric=today], .metric.overflowed[data-metric=cache]').length,
      more: document.getElementById('more-count').textContent,
      barFits: document.getElementById('bar').scrollWidth <= document.getElementById('bar').clientWidth + 1,
      metricsFit: document.getElementById('metrics').scrollWidth <= document.getElementById('metrics').clientWidth + 1,
      detailsList: document.getElementById('overflow-list').children.length,
      visibleMetrics: visible.length, firstVisible: visible[0]?.dataset.metric };
  })()`);
  const overflowActions = await overlay.webContents.executeJavaScript(`(async () => {
    document.getElementById('tab-overview').click();
    const button = document.querySelector('[data-action=details]'), panel = document.getElementById('details'), badge = document.getElementById('more-count');
    if (panel.classList.contains('open')) button.click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    document.querySelector('.metric:not([hidden]):not(.overflowed)')?.click();
    const metricKeptClosed = !panel.classList.contains('open'), labelDescribesHidden = button.getAttribute('aria-label').includes('收起指标');
    badge.click(); await new Promise(resolve => requestAnimationFrame(resolve));
    const summaryHasHiddenMetrics = [['total-detail','1,844,000'],['context-detail','114,400'],['turn-total-detail','86,420'],['speed-detail','28.4'],['tools-detail','17']].every(([id, value]) => { const node = document.getElementById(id); return node.textContent.includes(value) && node.getBoundingClientRect().height > 0; });
    return { metricKeptClosed, cOpened: panel.classList.contains('open'), badgeBelongsToC: badge.closest('button') === button, labelDescribesHidden, summaryHasHiddenMetrics };
  })()`);
  await new Promise(resolve => setTimeout(resolve, 200));
  fs.writeFileSync(path.join(artifactDirectory, 'narrow-details.png'), (await overlay.webContents.capturePage()).toPNG());
  if (Object.values(overflowActions).some(value => !value)) {
    const values = await overlay.webContents.executeJavaScript(`Object.fromEntries(['total-detail','context-detail','turn-total-detail','speed-detail','tools-detail'].map(id => { const node = document.getElementById(id); return [id, { text: node.textContent, height: node.getBoundingClientRect().height }]; }))`);
    throw new Error('Overflow hint changed C-only behavior: ' + JSON.stringify({ ...overflowActions, values }));
  }
  settings.update(previousSettings);
  publish();
  setVars({ lastHost: previousHost });
  positionOverlay();
  await new Promise(resolve => setTimeout(resolve, 300));
  const expandedAgain = await overlay.webContents.executeJavaScript("!document.getElementById('shell').classList.contains('compact') && getComputedStyle(document.querySelector('.statusbar .k')).display !== 'none'");
  if (!narrow.compact || narrow.hidden < 1 || narrow.firstVisible !== 'ttft' || !narrow.barFits || !narrow.metricsFit || narrow.detailsList !== narrow.extraHidden || !expandedAgain) throw new Error('Window resizing did not preserve metric priority and access: ' + JSON.stringify(narrow));
  const docking = await smokeDocking(ctx);
  const interactions = process.argv.includes('--smoke-no-mouse') ? { skipped: true } : await require('../test/smoke/smoke-interactions.cjs').checkInteractions({ overlay, settingsWindow, settings, publish, positionOverlay, artifactDirectory });
  const latest = getLatest();
  const report = { layout, settingsLayout, settingsScroll, settingsTypography, toolDetails, hiddenText, longDetailLayout, interactions, settingsPersistence: { uiChangeSaved: true, freshStoreRestored: true, reloadedControlRestored: true }, responsiveLabels: narrow.compact && expandedAgain, narrowOverflow: narrow, health: latest.health, ipcConnected: ipc.connected, selectionMode: latest.selection.mode, hasUsage: latest.session?.hasUsage ?? false };
  report.settingsFeatures = settingsFeatures;
  report.usage = usageCheck;
  report.opacity = opacityCheck;
  report.settingsUx = settingsUx;
  report.overflowActions = overflowActions;
  report.composerDocking = docking;
  fs.writeFileSync(path.join(artifactDirectory, 'smoke-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ smoke: 'passed', health: report.health, ipcConnected: report.ipcConnected, selectionMode: report.selectionMode, overflow: layout.overflow }));
  app.quit();
}

module.exports = { demoState, runSmokeCheck };
