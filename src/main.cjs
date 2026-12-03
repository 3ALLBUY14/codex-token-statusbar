'use strict';

const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, nativeTheme, screen, session, clipboard, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { WindowWatcher } = require('./window-watcher.cjs');
const { SessionStore } = require('./session-store.cjs');
const { CodexIpc } = require('./codex-ipc.cjs');
const { readCodexQuota } = require('./codex-quota.cjs');
const { DesktopNavigation } = require('./desktop-navigation.cjs');
const { VisibleChat, resolveVisibleSelection } = require('./visible-chat.cjs');
const { SettingsStore, cleanSettings } = require('./settings.cjs');
const { AutostartManager, initialSettingsView } = require('./autostart.cjs');
const { contextStatus } = require('./metrics.cjs');
const { requestPage } = require('./response-usage.cjs');
const { anchorPosition, displayPosition, positionPatch, clampBounds } = require('./display-position.cjs');
const { diagnosticSummary, diagnosticState, newerVersion, versionParts, RELEASE_URL, UPDATE_URL } = require('./diagnostics.cjs');
const { OverlayLayer } = require('./overlay-layer.cjs');
const { composerPosition, titlebarPosition } = require('./composer-position.cjs');
const overlayLayer = new OverlayLayer();

app.setName('Codex Token Statusbar');
const packageInfo = require('../package.json');
const displayVersion = packageInfo.displayVersion ?? app.getVersion();
const appIconFile = path.join(__dirname, '..', `${packageInfo.appIcon}.png`);
const appIconName = path.basename(packageInfo.appIcon);
const settingsLinks = new Set([
  'https://space.bilibili.com/14642527',
  'https://github.com/3ALLBUY14/codex-token-statusbar',
]);
const smoke = process.argv.includes('--smoke');
const demo = process.argv.includes('--demo');
const nativeUpdates = process.platform === 'win32' && !smoke && !demo;
const updateActivation = 'type=click&view=updates';
// Windows starts the registered notification activator with -Embedding.
const isNotificationLaunch = args => nativeUpdates && args.some(arg => arg.toLowerCase() === '-embedding');
if (nativeUpdates) {
  app.setAppUserModelId('io.github.3ALLBUY14.CodexTokenStatusbar');
  app.setToastActivatorCLSID('{AEFF8848-6C82-4123-8D2A-E15979826C83}');
}
const smokeAt = process.argv.indexOf('--artifacts');
const artifactDirectory = smokeAt >= 0 ? path.resolve(process.argv[smokeAt + 1]) : path.join(__dirname, '..', 'artifacts');
if (smoke || demo) app.setPath('userData', path.join(artifactDirectory, smoke ? 'smoke-profile' : 'demo-profile'));
else app.setPath('userData', path.join(app.getPath('appData'), 'CodexTokenStatusbar'));

let overlay, settingsWindow, tray, store, ipc, navigation, visibleChat, settings, autostart, nativeWatcher, lastHost, latest, publishTimer;
let trayClickTimer = null;
let appReady = false;
let pendingSettingsPane = null;
let overlaySize = { width: 600, height: 56 };
let quitting = false;
let overlayLoaded = false;
let manuallyHidden = false;
let hostVisible = false;
let ownForeground = false;
let previewFixture = false;
let fixtureOverride = null;
let fixtureRequests = null;
let compactLayout = null;
let dragSession = null;
let watcherLastSampleAt = 0;
let watcherError = null;
let watcherWatchdog;
let settingsWantsTools = false;
let catalogCache = null;
let catalogSignature = '';
let updateSession, updateTimer, updateRequest;
let updateResult = null, lastNotifiedRelease = null;
let updateNotification = null, updateNotificationPending = false;
let lastUpdateActivation = -Infinity;
let settingsCaptionDark;
const updateInterval = 24 * 60 * 60 * 1000;
const quotaInterval = 5 * 60 * 1000;
let officialQuota = null, quotaStatus = null, quotaTimer, quotaRequest;
let composerSample = null, hostHandle = 0, dockStatus = 'off';
let deliverySequence = 0, deliveryEpoch = 0, deliverySelection = null;
function previewOpacity(value) {
  const opacity = Number.isFinite(value) ? Math.max(0.2, Math.min(1, value)) : null;
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('statusbar:opacity-preview', opacity);
}

function updateActivity() {
  const active = hostVisible || Boolean(settingsWindow?.isVisible());
  store?.setActive(active);
  navigation?.setActive(active);
  visibleChat?.setActive(active);
}

function runtimeStatus() {
  const watcherState = nativeWatcher?.status();
  const watcherRunning = watcherState?.geometryRunning ?? false;
  return {
    version: displayVersion,
    watcherRunning,
    watcherHealthy: watcherState?.geometryHealthy ?? false,
    watcherBackend: watcherState?.backend ?? null,
    titleHealthy: watcherState?.titleHealthy ?? false,
    titleError: watcherState?.titleError ?? null,
    indexError: visibleChat?.indexError ?? null,
    indexCached: Boolean(visibleChat?.indexError && visibleChat?.indexed),
    displayCount: screen.getAllDisplays().length,
    displayScale: currentDisplay().scaleFactor,
    watcherLastSampleAt: watcherLastSampleAt || null,
    watcherError,
    codexForeground: hostVisible,
    overlayVisible: Boolean(overlay && !overlay.isDestroyed() && overlay.isVisible()),
    manuallyHidden,
    desktopCompatibility: settings.value.desktopCompatibility,
    overlayTopmost: Boolean(overlay && !overlay.isDestroyed() && overlay.isAlwaysOnTop()),
    composerDock: dockStatus,
    autostart: autostart?.status() ?? { supported: false, enabled: false, matchesCurrent: false },
    testMode: smoke || demo,
  };
}

const validSender = event => [overlay, settingsWindow].some(win => win && !win.isDestroyed() && win.webContents === event.sender);
function settingsFailure(error) {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'UNKNOWN';
  const message = code === 'ENOSPC' ? '磁盘空间不足，设置未保存。' : ['EACCES', 'EPERM'].includes(code) ? `设置文件无法写入（${code}），请检查目录权限或安全软件拦截。` : `设置未能保存（${code}），请稍后重试。`;
  return { ok: false, error: { code, message } };
}

async function fetchRelease() {
  if (smoke) return { ok: true, tag: 'V99.0', newer: true };
  try {
    const response = await updateSession.fetch(UPDATE_URL, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CodexTokenStatusbar' },
    });
    if (!response.ok) throw new Error('update-http-error');
    const body = await response.text();
    if (body.length > 256000) throw new Error('update-response-limit');
    const release = JSON.parse(body);
    if (typeof release.tag_name !== 'string' || !versionParts(release.tag_name) || release.draft || release.prerelease) throw new Error('update-invalid-release');
    return { ok: true, tag: release.tag_name, newer: newerVersion(release.tag_name, displayVersion) };
  } catch {
    return { ok: false, message: '暂时无法检查更新，可直接打开 GitHub 发布页。' };
  }
}

function openUpdateNotification() {
  const now = performance.now();
  // Windows can deliver both an activation callback and an instance click.
  if (quitting || now - lastUpdateActivation < 250) return;
  lastUpdateActivation = now;
  openSettings('updates');
}

function escapeXml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));
}

function showUpdateNotification(tag) {
  if (updateNotificationPending || !Notification.isSupported()) return;
  const notification = new Notification({
    id: 'CodexReleaseUpdate',
    toastXml: `<toast launch="${escapeXml(updateActivation)}">
      <visual><binding template="ToastGeneric">
        <text>状态条有新版 ${escapeXml(tag)}</text>
        <text>点击查看版本更新。</text>
      </binding></visual>
      <audio silent="true"/>
    </toast>`,
  });
  updateNotification = notification;
  updateNotificationPending = true;
  notification.once('click', openUpdateNotification);
  notification.once('show', () => {
    updateNotificationPending = false;
    lastNotifiedRelease = tag;
    try { settings.update({ lastNotifiedRelease }); } catch { /* Keep the reminder deduplicated in memory. */ }
  });
  notification.once('failed', () => {
    if (updateNotification !== notification) return;
    updateNotification = null;
    updateNotificationPending = false;
  });
  try { notification.show(); }
  catch {
    updateNotification = null;
    updateNotificationPending = false;
  }
}

async function checkUpdates(background = false) {
  if (!updateRequest) {
    updateRequest = fetchRelease().then(result => {
      if (result.ok || !updateResult?.ok) updateResult = result;
      return result;
    }).finally(() => {
      updateRequest = null;
      queuePublish();
    });
    queuePublish();
  }
  const result = await updateRequest;
  if (background && !quitting && result.newer && nativeUpdates && settings.value.updateMode === 'popup'
      && (!lastNotifiedRelease || newerVersion(result.tag, lastNotifiedRelease))) {
    showUpdateNotification(result.tag);
  }
  return result;
}

function scheduleUpdateCheck(delay = 5000) {
  clearTimeout(updateTimer);
  if (quitting || smoke || demo || settings.value.updateMode === 'manual') return;
  // Let Electron register the Windows notification identity before the first check.
  if (nativeUpdates && settings.value.updateMode === 'popup') Notification.isSupported();
  updateTimer = setTimeout(() => {
    scheduleUpdateCheck(updateInterval);
    void checkUpdates(true);
  }, delay);
}

async function refreshQuota() {
  if (quitting || smoke || demo || quotaRequest) return;
  clearTimeout(quotaTimer);
  const request = quotaRequest = new AbortController();
  quotaStatus = 'refreshing';
  queuePublish();
  const quota = await readCodexQuota(packageInfo.version, request.signal);
  quotaRequest = null;
  if (quitting) return;
  if (quota) officialQuota = quota;
  quotaStatus = quota ? null : 'unavailable';
  quotaTimer = setTimeout(refreshQuota, quotaInterval);
  queuePublish();
}

function refreshData() {
  ipc.refreshBinding();
  store.scan();
  void refreshQuota();
}

function publish() {
  if (!store || quitting) return;
  const route = navigation?.status();
  const selection = route ? { ...ipc.status(), ...resolveVisibleSelection(route, visibleChat.status(navigation.processId), Boolean(visibleChat.titleForId(route.threadId))) } : ipc.status();
  latest = store.snapshot(settings.value, selection, { includeRecords: Boolean(settingsWindow?.isVisible() && settingsWantsTools), includeSessions: Boolean(settingsWindow?.isVisible()) });
  latest.quota = { source: 'local', ...(officialQuota ?? latest.quota), status: quotaStatus };
  if (settingsWindow?.isVisible()) {
    const signature = `${store.revision}:${visibleChat?.stamp}`;
    if (catalogSignature !== signature || !catalogCache) {
      catalogCache = latest.sessions.map(item => ({ ...item, title: visibleChat?.titleForId(item.id) ?? null }));
      catalogSignature = signature;
    }
    latest.sessions = catalogCache;
  }
  latest.selection.title = visibleChat?.titleForId(latest.selection.threadId) ?? null;
  latest.settings = { ...settings.value, ...currentPositionSettings() };
  latest.runtime = runtimeStatus();
  if (process.argv.includes('--health-report')) {
    try {
      fs.mkdirSync(artifactDirectory, { recursive: true });
      fs.writeFileSync(path.join(artifactDirectory, 'running-health.json'), JSON.stringify({
        pid: process.pid, version: displayVersion, updatedAt: new Date().toISOString(), ipcConnected: ipc.connected,
        selected: Boolean(latest.selection.threadId), routeCount: ipc.routes.size,
        accountingMethod: latest.session?.accounting?.method ?? null, accountingPartial: Boolean(latest.session?.accounting?.partial),
        relatedThreads: latest.session?.accounting?.relatedThreads ?? 0,
        selectionSource: latest.selection.source, navigationKnown: navigation?.status().known ?? false,
        selectionMode: latest.selection.mode, hasUsage: latest.session?.hasUsage ?? false,
        pinned: Boolean(settings.value.pinnedThreadId),
        watcherRunning: latest.runtime.watcherRunning, watcherHealthy: latest.runtime.watcherHealthy,
        watcherBackend: latest.runtime.watcherBackend, titleHealthy: latest.runtime.titleHealthy,
        indexError: latest.runtime.indexError, cacheHits: latest.health.cacheHits, cacheError: latest.health.cacheError,
        displayCount: latest.runtime.displayCount, displayScale: latest.runtime.displayScale,
        overlayVisible: latest.runtime.overlayVisible, overlayTopmost: latest.runtime.overlayTopmost, composerDock: latest.runtime.composerDock,
        quotaSource: latest.quota.source, quotaStatus, quotaRecordedAt: latest.quota.recordedAt ?? null,
        quotaWindows: latest.quota.windows?.map(window => window.minutes) ?? [],
        toolsTotal: latest.session?.toolUsage?.total ?? 0, toolsRecords: latest.session?.toolUsage?.records?.length ?? 0,
      }, null, 2));
    } catch { /* Optional diagnostics must not interrupt the overlay. */ }
  }
  latest.dark = settings.value.theme === 'dark' || settings.value.theme === 'system' && nativeTheme.shouldUseDarkColors;
  if (settings.value.contextOverride && latest.session) {
    latest.session.context.capacity = settings.value.contextOverride;
    latest.session.context.percent = latest.session.context.used === null ? null : latest.session.context.used * 100 / settings.value.contextOverride;
    latest.session.context.overridden = true;
    Object.assign(latest.session.context, contextStatus(latest.session.context.percent, settings.value.contextOverride));
  }
  const displayState = fixtureOverride ? { ...fixtureOverride, settings: { ...settings.value, ...currentPositionSettings() } } : previewFixture || demo ? makeDemoState() : latest;
  displayState.update = { ...updateResult, checking: Boolean(updateRequest) };
  const selectionKey = `${displayState.selection.mode}:${displayState.selection.threadId ?? ''}`;
  if (selectionKey !== deliverySelection) { deliverySelection = selectionKey; deliveryEpoch++; }
  displayState.delivery = { sequence: ++deliverySequence, epoch: deliveryEpoch, sentAt: Date.now() };
  displayState.diagnostic = diagnosticState(displayState);
  if (overlay && !overlay.isDestroyed() && (!overlayLoaded || overlay.isVisible() || settings.value.dockToComposer || demo)) {
    const session = displayState.session;
    const strip = stats => stats ? { ...stats, records: [] } : stats;
    const lightweight = session ? { ...session, toolUsage: strip(session.toolUsage), turnToolUsage: strip(session.turnToolUsage), lastTurn: session.lastTurn ? { ...session.lastTurn, toolUsage: strip(session.lastTurn.toolUsage) } : null, runningTools: [], turnRunningTools: [] } : null;
    overlay.webContents.send('statusbar:snapshot', { ...displayState, sessions: [], session: lightweight });
  }
  if (settingsWindow && !settingsWindow.isDestroyed() && (settingsWindow.isVisible() || smoke || demo)) {
    if (displayState.dark !== settingsCaptionDark) {
      settingsWindow.setTitleBarOverlay(settingsCaption(displayState.dark));
      settingsCaptionDark = displayState.dark;
    }
    settingsWindow.webContents.send('statusbar:snapshot', { ...displayState, appIconName });
  }
  if (tray) {
    const total = latest.session?.hasUsage ? latest.session.totals.total_tokens.toLocaleString('zh-CN') : '—';
    tray.setToolTip(`Codex Token 状态条\n会话 ${total} tokens\n上下文 ${latest.session?.context.percent?.toFixed(1) ?? '—'}%`);
  }
}
function queuePublish() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(publish, 100);
}

function currentDisplay() { return lastHost ? screen.getDisplayMatching(lastHost) : screen.getPrimaryDisplay(); }
function currentPositionSettings() {
  const position = displayPosition(settings.value, currentDisplay(), screen.getAllDisplays());
  return { placement: settings.value.dockToComposer ? settings.value.dockTarget === 'titlebar' ? 'top-right' : 'bottom-center' : position.placement, offsetX: position.offsetX, offsetY: position.offsetY };
}
function updatePositionSettings(patch) {
  if (!patch || typeof patch !== 'object') return settings.value;
  const host = currentDisplay(), position = displayPosition(settings.value, host, screen.getAllDisplays());
  const location = Object.fromEntries(['placement', 'offsetX', 'offsetY'].filter(key => Object.hasOwn(patch, key)).map(key => [key, patch[key]]));
  if (!Object.keys(location).length) return settings.update(patch);
  // Clean renderer input before putting it into a display-specific profile.
  const clean = cleanSettings(location, { ...settings.value, ...currentPositionSettings() });
  const rest = Object.fromEntries(Object.entries(patch).filter(([key]) => !Object.hasOwn(location, key)));
  return settings.update({ ...rest, ...positionPatch(settings.value, host, position.display, Object.fromEntries(Object.keys(location).map(key => [key, clean[key]]))) });
}

function dragOverlay(action, point) {
  if (action === 'start') {
    if (!settings.value.allowDrag || settings.value.dockToComposer || !overlay.isVisible()) return;
    const cursor = point && Number.isFinite(point.x) && Number.isFinite(point.y) && Math.abs(point.x) < 100000 && Math.abs(point.y) < 100000 ? point : screen.getCursorScreenPoint();
    dragSession = { cursor, bounds: overlay.getBounds(), moved: false };
    return;
  }
  if (!dragSession) return;
  if (action === 'move' || action === 'end') {
    const cursor = screen.getCursorScreenPoint();
    if (Math.hypot(cursor.x - dragSession.cursor.x, cursor.y - dragSession.cursor.y) >= 4) dragSession.moved = true;
    positionOverlay();
  }
  if (action !== 'end' && action !== 'cancel') return;
  const moved = dragSession.moved;
  dragSession = null;
  if (action === 'end' && moved) {
    const target = overlay.getBounds();
    const host = currentDisplay(), destination = screen.getDisplayMatching(target), position = currentPositionSettings();
    const anchor = anchorPosition(!settings.value.rememberDisplayPositions || destination.id === host.id ? lastHost || host.workArea : destination.workArea, target, position.placement);
    try { settings.update(positionPatch(settings.value, host, destination, { placement: position.placement, offsetX: target.x - anchor.x, offsetY: target.y - anchor.y })); }
    catch (error) {
      const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'UNKNOWN';
      overlay.webContents.send('statusbar:drag-error', `位置未能保存（${code}），已恢复原位置。`);
    }
    publish();
  }
  positionOverlay();
}

function positionOverlay() {
  updateActivity();
  if (!overlay || overlay.isDestroyed() || !overlayLoaded) return;
  const value = settings.value;
  nativeWatcher?.setComposerTracking(value.dockToComposer, value.dockTarget);
  const titlebar = value.dockToComposer && value.dockTarget === 'titlebar';
  const host = currentDisplay(), position = displayPosition(value, host, screen.getAllDisplays());
  const display = position.display;
  const bounds = display.id === host.id ? lastHost || host.workArea : display.workArea;
  let work = titlebar ? host.bounds : display.workArea;
  const composer = value.dockToComposer && hostVisible && composerSample && (composerSample.target ?? 'composer') === value.dockTarget && Date.now() - composerSample.at < 3500 && composerSample.handle === hostHandle && lastHost && composerSample.host.width === lastHost.width && composerSample.host.height === lastHost.height ? {
    ...composerSample.rect, x: composerSample.rect.x + lastHost.x - composerSample.host.x, y: composerSample.rect.y + lastHost.y - composerSample.host.y,
  } : null;
  const hostWork = titlebar ? host.bounds : host.workArea;
  const dockHost = lastHost && { x: Math.max(lastHost.x, hostWork.x), y: Math.max(lastHost.y, hostWork.y), width: Math.min(lastHost.x + lastHost.width, hostWork.x + hostWork.width) - Math.max(lastHost.x, hostWork.x), height: Math.min(lastHost.y + lastHost.height, hostWork.y + hostWork.height) - Math.max(lastHost.y, hostWork.y) };
  const availableWidth = Math.min(Math.max(200, composer?.width ?? bounds.width - 24), work.width);
  let width = Math.min(overlaySize.width, availableWidth);
  const compact = availableWidth / value.scale < 470;
  const barHeight = overlaySize.barHeight ?? Math.ceil(52 * value.scale);
  const dock = composer && (titlebar ? titlebarPosition : composerPosition)(dockHost, composer, { width, height: Math.min(overlaySize.height, work.height) }, barHeight, value.composerAlignment);
  const availableHeight = dock ? titlebar ? dockHost.y + dockHost.height - dock.y : dock.y + dock.height - dockHost.y : work.height;
  const titlebarHeight = titlebar ? composer?.height ?? 32 : null;
  if (compactLayout?.compact !== compact || compactLayout?.availableWidth !== availableWidth || compactLayout?.availableHeight !== availableHeight || compactLayout?.titlebarHeight !== titlebarHeight) {
    compactLayout = { compact, availableWidth, availableHeight, titlebarHeight };
    overlay.webContents.send('statusbar:compact', compactLayout);
  }
  let height = Math.min(overlaySize.height, work.height);
  const anchor = anchorPosition(bounds, { width, height }, position.placement);
  let x = anchor.x + position.offsetX;
  let y = anchor.y + position.offsetY;
  const previousDockStatus = dockStatus;
  dockStatus = !value.dockToComposer ? 'off' : !hostVisible ? 'host-hidden' : dock ? dock.edge : 'waiting';
  if (dock) { ({ x, y, width, height } = dock); work = hostWork; }
  else if (dragSession?.moved && !value.dockToComposer) {
    const cursor = screen.getCursorScreenPoint();
    work = screen.getDisplayNearestPoint(cursor).workArea;
    width = Math.min(dragSession.bounds.width, work.width);
    height = Math.min(dragSession.bounds.height, work.height);
    x = dragSession.bounds.x + cursor.x - dragSession.cursor.x;
    y = dragSession.bounds.y + cursor.y - dragSession.cursor.y;
  } else if (!value.rememberDisplayPositions) {
    work = screen.getDisplayMatching({ x: Math.round(x), y: Math.round(y), width, height }).workArea;
  }
  const next = clampBounds({ x, y, width, height }, work);
  const current = overlay.getBounds();
  if (Object.keys(next).some(key => next[key] !== current[key])) overlay.setBounds(next);
  const visible = !manuallyHidden && (value.dockToComposer ? Boolean(dock && (hostVisible || ownForeground)) : smoke || demo || value.alwaysVisible || hostVisible || Boolean(ownForeground && settingsWindow?.isFocused()));
  const currentVisible = overlay.isVisible();
  if (visible && !currentVisible) overlay.showInactive();
  if (visible) maintainOverlayLayer(!currentVisible);
  if (!visible && currentVisible) {
    dragSession = null;
    overlay.hide();
    overlay.webContents.send('statusbar:collapse');
  }
  if (visible !== currentVisible || previousDockStatus !== dockStatus) queuePublish();
}

function maintainOverlayLayer(force = false) {
  overlayLayer.maintain(overlay, { enabled: settings.value.desktopCompatibility, suspended: Boolean(settingsWindow?.isFocused()), force });
}

function restorePosition() {
  settings.update({ placement: 'top-right', offsetX: 0, offsetY: 0, displayPositions: [], dockToComposer: false });
  manuallyHidden = false;
  publish();
  positionOverlay();
  overlay.showInactive();
}

function watchWindows() {
  if (process.platform !== 'win32' || smoke || demo) return;
  const script = app.isPackaged ? path.join(process.resourcesPath, 'window-watch.ps1') : path.join(__dirname, '..', 'scripts', 'window-watch.ps1');
  const executable = app.isPackaged ? path.join(process.resourcesPath, 'WindowHelper.exe') : path.join(__dirname, '..', 'artifacts', 'native-helper', 'WindowHelper.exe');
  const watcher = nativeWatcher = new WindowWatcher({ executable, script });
  watcherLastSampleAt = 0;
  watcher.on('sample', sample => {
      watcherLastSampleAt = Date.now();
      watcherError = null;
      navigation?.setHost(sample.processId, sample.windowCount);
      if (sample.visible && watcher.status().backend === 'powershell') visibleChat?.observe(sample.documentTitle, sample.processId, sample.handle);
      queuePublish();
      ownForeground = sample.ownForeground === true;
      if (ownForeground) { positionOverlay(); return; }
      const previousHostVisible = hostVisible;
      hostVisible = sample.visible === true;
      if (hostVisible && sample.handle !== hostHandle) composerSample = null;
      if (hostVisible) hostHandle = sample.handle;
      else composerSample = null;
      if (hostVisible && [sample.x, sample.y, sample.width, sample.height].every(Number.isFinite)) {
        const physical = { x: sample.x, y: sample.y, width: sample.width, height: sample.height };
        lastHost = screen.screenToDipRect(null, physical);
      }
      positionOverlay();
      if (hostVisible !== previousHostVisible) queuePublish();
  });
  watcher.on('composer', sample => {
    if (!hostVisible || sample.handle !== hostHandle) return;
    composerSample = sample.rect && lastHost ? { handle: sample.handle, target: sample.target, rect: screen.screenToDipRect(null, sample.rect), host: { ...lastHost }, at: Date.now() } : null;
    positionOverlay();
  });
  watcher.on('title', sample => { visibleChat?.observe(sample.documentTitle, sample.processId, sample.handle); queuePublish(); });
  watcher.on('status', () => { watcherError = watcher.status().error; queuePublish(); });
  watcher.on('reset', () => {
    ownForeground = false;
    visibleChat?.observe(null, 0, 0);
    hostVisible = false;
    composerSample = null; hostHandle = 0;
    positionOverlay();
    queuePublish();
  });
  watcher.start();
}

function checkWatcher() {
  if (!quitting) { nativeWatcher?.check(); positionOverlay(); }
}

function createOverlay() {
  overlay = new BrowserWindow({
    title: 'Codex Token 状态条', width: overlaySize.width, height: overlaySize.height,
    transparent: true, frame: false, show: false, alwaysOnTop: true, skipTaskbar: true,
    resizable: false, minimizable: false, maximizable: false, focusable: false,
    hasShadow: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: !smoke },
  });
  overlay.setIgnoreMouseEvents(false);
  overlay.setAlwaysOnTop(true, settings.value.desktopCompatibility ? 'pop-up-menu' : 'floating');
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.webContents.on('will-navigate', event => event.preventDefault());
  overlay.webContents.once('did-finish-load', () => { overlayLoaded = true; publish(); positionOverlay(); });
  overlay.loadFile(path.join(__dirname, 'ui', 'index.html'));
  overlay.on('close', event => { if (!quitting) { event.preventDefault(); manuallyHidden = true; overlay.hide(); } });
}

function settingsCaption(dark) {
  return { height: 36, color: dark ? '#191c22' : '#ffffff', symbolColor: dark ? '#f1f3f7' : '#182230' };
}

function openSettings(pane) {
  const openPane = win => {
    if (win.isDestroyed()) return;
    if (pane === 'requests') win.webContents.send('statusbar:request-filters');
    if (pane === 'updates') win.webContents.send('statusbar:show-updates');
  };
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    const opened = settingsWindow;
    if (opened.isMinimized()) opened.restore();
    opened.show();
    opened.focus();
    if (opened.webContents.isLoadingMainFrame()) opened.webContents.once('did-finish-load', () => openPane(opened));
    else openPane(opened);
    return;
  }
  settingsCaptionDark = latest?.dark ?? nativeTheme.shouldUseDarkColors;
  settingsWindow = new BrowserWindow({
    title: 'Codex Token 状态条设置', width: 734, height: 650, minWidth: 460, minHeight: 500,
    show: false, titleBarStyle: 'hidden', titleBarOverlay: settingsCaption(settingsCaptionDark),
    icon: appIconFile, backgroundColor: settingsCaptionDark ? '#111318' : '#f6f7fa',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: !smoke },
  });
  settingsWindow.setMenu(null);
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWindow.webContents.on('will-navigate', event => event.preventDefault());
  settingsWindow.webContents.on('did-start-loading', () => previewOpacity(null));
  const opened = settingsWindow;
  opened.once('ready-to-show', () => {
    if (opened.isDestroyed()) return;
    opened.show();
    opened.focus();
    updateActivity();
    publish();
    openPane(opened);
  });
  settingsWindow.loadFile(path.join(__dirname, 'ui', 'settings.html'));
  settingsWindow.on('focus', positionOverlay);
  settingsWindow.on('blur', positionOverlay);
  settingsWindow.on('closed', () => { previewOpacity(null); settingsWindow = null; settingsWantsTools = false; positionOverlay(); });
}

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(appIconFile).resize({ width: 32, height: 32, quality: 'best' }));
  const safeTrayUpdate = action => {
    try { action(); }
    catch { /* Avoid crashing the tray on transient filesystem permission failures. */ }
  };
  const menu = () => {
    const startupState = autostart?.status() ?? { supported: false, enabled: false };
    return Menu.buildFromTemplate([
      { label: 'Codex Token 状态条', enabled: false },
      { label: manuallyHidden ? '显示浮条' : '隐藏浮条', click: () => { manuallyHidden = !manuallyHidden; positionOverlay(); } },
      { label: '设置与聊天选择…', click: () => openSettings() },
      { label: updateResult?.newer ? `发现新版 ${updateResult.tag}…` : '版本更新…', click: () => openSettings('updates') },
      { label: '恢复浮条位置', click: () => safeTrayUpdate(restorePosition) },
      { label: '刷新用量与额度', click: refreshData },
      { type: 'separator' },
      { label: '跟随当前聊天', type: 'checkbox', checked: !settings.value.pinnedThreadId, click: () => safeTrayUpdate(() => { settings.update({ pinnedThreadId: null }); publish(); }) },
      { label: '始终显示', type: 'checkbox', checked: settings.value.alwaysVisible, click: item => safeTrayUpdate(() => { settings.update({ alwaysVisible: item.checked }); publish(); positionOverlay(); }) },
      ...(startupState.supported ? [{ label: '开机自启动', type: 'checkbox', checked: startupState.enabled, click: item => safeTrayUpdate(() => { autostart.setEnabled(item.checked); publish(); }) }] : []),
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]);
  };
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  tray.on('click', () => {
    clearTimeout(trayClickTimer);
    trayClickTimer = setTimeout(() => {
      trayClickTimer = null;
      manuallyHidden = !manuallyHidden;
      positionOverlay();
    }, 220);
  });
  tray.on('double-click', () => {
    clearTimeout(trayClickTimer);
    trayClickTimer = null;
    openSettings();
  });
}

const smokeRunner = smoke || demo ? require('./smoke-runner.cjs') : null;
const makeDemoState = () => smokeRunner.demoState({ settings, currentPositionSettings, appIconName, displayVersion, autostart });

if (process.argv.includes('--quit') || !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_, args) => {
    if (args.includes('--quit')) { app.quit(); return; }
    if (args.includes('--autostart') || args.includes('--silent')) return;
    const pane = args.includes('--updates') || isNotificationLaunch(args) ? 'updates' : 'default';
    if (!appReady) { pendingSettingsPane = pane; return; }
    manuallyHidden = false;
    positionOverlay();
    openSettings(pane === 'updates' ? 'updates' : undefined);
  });
  app.whenReady().then(async () => {
    settings = new SettingsStore(app.getPath('userData'));
    autostart = new AutostartManager({
      appData: app.getPath('appData'),
      execPath: process.execPath,
      shell,
      mock: smoke || demo,
    });
    lastNotifiedRelease = settings.value.lastNotifiedRelease;
    store = new SessionStore(undefined, { cacheDirectory: smoke || demo ? null : app.getPath('userData') });
    ipc = new CodexIpc();
    // Renderers cannot request remote resources. Update checks use an isolated,
    // in-memory session with a single allowed endpoint and no credentials.
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, callback) => callback({ cancel: true }));
    updateSession = session.fromPartition('codex-token-update', { cache: false });
    updateSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== UPDATE_URL || details.method !== 'GET' }));
    createOverlay();
    if (!smoke && !demo) buildTray();
    ipcMain.on('statusbar:ready', event => { if (validSender(event)) { if (demo) event.sender.send('statusbar:snapshot', makeDemoState()); else publish(); } });
    ipcMain.on('statusbar:resize', (event, size) => {
      if (event.sender !== overlay.webContents || !Number.isFinite(size?.width) || !Number.isFinite(size?.height)) return;
      overlaySize = { width: Math.max(160, Math.min(1400, Math.ceil(size.width))), height: Math.max(20, Math.min(1600, Math.ceil(size.height))), barHeight: Number.isFinite(size.barHeight) ? Math.max(20, Math.min(160, Math.ceil(size.barHeight))) : overlaySize.barHeight };
      positionOverlay();
    });
    ipcMain.on('statusbar:drag', (event, action, point) => { if (event.sender === overlay.webContents && ['start', 'move', 'end', 'cancel'].includes(action)) dragOverlay(action, point); });
    ipcMain.on('statusbar:opacity-preview', (event, value) => { if (settingsWindow && event.sender === settingsWindow.webContents) previewOpacity(value); });
    ipcMain.on('statusbar:open-settings', (event, pane) => { if (validSender(event)) openSettings(pane); });
    ipcMain.handle('statusbar:restore-position', event => {
      if (!validSender(event)) throw new Error('Invalid sender');
      try { restorePosition(); return { ok: true }; } catch (error) { return settingsFailure(error); }
    });
    ipcMain.handle('statusbar:autostart', (event, enabled) => {
      if (event.sender !== settingsWindow?.webContents) throw new Error('Invalid sender');
      try {
        const state = autostart.setEnabled(enabled === true);
        publish();
        return { ok: true, autostart: state };
      } catch (error) {
        return settingsFailure(error);
      }
    });
    ipcMain.on('statusbar:refresh', event => { if (validSender(event)) refreshData(); });
    ipcMain.on('statusbar:tool-interest', (event, enabled) => {
      if (event.sender !== settingsWindow?.webContents) return;
      settingsWantsTools = enabled === true;
      queuePublish();
    });
    ipcMain.handle('statusbar:model-requests', (event, threadId, filters) => {
      if (!validSender(event)) throw new Error('Invalid sender');
      if (!threadId) return null;
      if (fixtureOverride || previewFixture || demo) {
        const selected = fixtureOverride ? fixtureOverride.session : makeDemoState().session;
        return threadId === selected?.threadId ? requestPage(fixtureRequests, filters) : null;
      }
      return threadId === latest?.session?.threadId ? store.modelRequests(threadId, filters) : null;
    });
    ipcMain.handle('statusbar:copy-diagnostics', event => {
      if (event.sender !== settingsWindow?.webContents) throw new Error('Invalid sender');
      const text = diagnosticSummary(latest, `${process.platform}-${process.arch}`);
      if (!smoke) clipboard.writeText(text);
      return smoke ? { ok: true, text } : { ok: true };
    });
    ipcMain.handle('statusbar:open-release', async event => {
      if (event.sender !== settingsWindow?.webContents) throw new Error('Invalid sender');
      if (!smoke) await shell.openExternal(RELEASE_URL);
      return { ok: true };
    });
    ipcMain.handle('statusbar:open-settings-link', async (event, url) => {
      if (event.sender !== settingsWindow?.webContents || !settingsLinks.has(url)) throw new Error('Invalid settings link');
      if (!smoke) await shell.openExternal(url);
    });
    ipcMain.handle('statusbar:check-update', async event => {
      if (event.sender !== settingsWindow?.webContents) throw new Error('Invalid sender');
      return checkUpdates();
    });
    ipcMain.on('statusbar:quit', event => { if (validSender(event)) app.quit(); });
    ipcMain.handle('statusbar:settings', (event, patch) => {
      if (!validSender(event)) throw new Error('Invalid sender');
      let value;
      const previousUpdateMode = settings.value.updateMode;
      try { value = updatePositionSettings(patch); }
      catch (error) {
        if (patch && Object.hasOwn(patch, 'opacity')) previewOpacity(null);
        return settingsFailure(error);
      }
      if (value.updateMode !== previousUpdateMode) scheduleUpdateCheck();
      publish();
      if (patch && Object.hasOwn(patch, 'opacity')) previewOpacity(null);
      positionOverlay();
      return { ok: true, value };
    });
    store.on('updated', queuePublish);
    ipc.on('status', queuePublish);
    nativeTheme.on('updated', queuePublish);
    screen.on('display-metrics-changed', positionOverlay);
    screen.on('display-removed', positionOverlay);
    ipc.start();
    if (!smoke && !demo) {
      navigation = new DesktopNavigation();
      visibleChat = new VisibleChat(store.home);
      navigation.on('status', queuePublish);
      visibleChat.on('status', queuePublish);
      navigation.start();
      visibleChat.start();
    }
    await store.start();
    publish();
    watchWindows();
    void refreshQuota();
    if (nativeUpdates) Notification.handleActivation(details => {
      if (details.type === 'click' && details.arguments === updateActivation) openUpdateNotification();
    });
    scheduleUpdateCheck();
    appReady = true;
    const launchView = pendingSettingsPane ?? initialSettingsView(process.argv, { smoke, demo, isNotification: isNotificationLaunch(process.argv) });
    pendingSettingsPane = null;
    if (launchView === 'updates') openUpdateNotification();
    else if (launchView === 'default') openSettings();
    if (!smoke && !demo) watcherWatchdog = setInterval(checkWatcher, 1000);
    if (demo) overlay.webContents.once('did-finish-load', () => overlay.webContents.send('statusbar:snapshot', makeDemoState()));
    if (smoke) {
      smokeRunner.runSmokeCheck({
        app, screen, settings, autostart, overlay, openSettings,
        getSettingsWindow: () => settingsWindow,
        publish, positionOverlay, currentDisplay, currentPositionSettings, makeDemoState,
        artifactDirectory, displayVersion, ipc,
        getLatest: () => latest,
        setPreviewFixture: value => { previewFixture = value; },
        setFixtures: (override, records = null) => { fixtureOverride = override; if (records !== undefined) fixtureRequests = records; },
        getVars: () => ({ lastHost, hostVisible, hostHandle, composerSample, overlaySize, manuallyHidden, dockStatus }),
        setVars: patch => {
          if (Object.hasOwn(patch, 'lastHost')) lastHost = patch.lastHost;
          if (Object.hasOwn(patch, 'hostVisible')) hostVisible = patch.hostVisible;
          if (Object.hasOwn(patch, 'hostHandle')) hostHandle = patch.hostHandle;
          if (Object.hasOwn(patch, 'composerSample')) composerSample = patch.composerSample;
          if (Object.hasOwn(patch, 'overlaySize')) overlaySize = patch.overlaySize;
          if (Object.hasOwn(patch, 'manuallyHidden')) manuallyHidden = patch.manuallyHidden;
        },
      }).catch(error => { console.error(error.stack ?? error.message); app.exit(1); });
    }
  }).catch(error => { console.error(error.stack ?? error.message); app.exit(1); });
}
app.on('window-all-closed', () => {});
app.on('before-quit', () => {
  quitting = true;
  clearTimeout(publishTimer);
  clearTimeout(trayClickTimer);
  clearTimeout(updateTimer);
  clearTimeout(quotaTimer);
  quotaRequest?.abort();
  clearInterval(watcherWatchdog);
  ipc?.stop();
  navigation?.stop();
  visibleChat?.stop();
  store?.stop();
  nativeWatcher?.stop();
  tray?.destroy();
});
