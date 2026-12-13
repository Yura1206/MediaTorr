import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, session, shell } from 'electron';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { LocalStorage } from './services/storage';
import { SearchEngine } from './services/search-engine';
import { appDetector } from './services/app-detector';
import { posterService } from './services/poster-service';
import { RutorProvider } from './providers/rutor';
import { NnmClubProvider } from './providers/nnmclub';
import { MegapeerProvider } from './providers/megapeer';
import { TorrentKinoProvider } from './providers/torrentkino';
import { RutrackerProvider } from './providers/rutracker';
import { APP_USER_AGENT, DEFAULT_BACKUP_WORKER_URL, DEFAULT_CLOUDFLARE_WORKER_URL, fetchPage, fetchViaGatewayCascade, getGatewayConfig, isKnownBlockedTracker, mapConcurrent, ProviderError } from './providers/provider';
import { cleanAndDeduplicateVoices, parseTopicHtml } from './lib/metadata';
import { parseAndNormalizeRuTrackerCookies } from './lib/cookies';
import { autoCorrectTitle, transcribeAudio } from './services/whisper-service';
import type { AppSettings, GatewayTestResult, RuTrackerGatewayAuthRequest, RuTrackerGatewayAuthResponse, SearchRequest, TorrentResult } from '../shared/types';

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
// Отключаем MediaRouter и mDNS обнаружение локальных устройств (Chromecast/DIAL),
// чтобы Chromium не открывал слушающие UDP-порты и Windows Firewall не выдавал предупреждение
app.commandLine.appendSwitch('disable-features', 'MediaRouter,DialMediaRouteProvider');

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow: BrowserWindow | undefined;
let storage: LocalStorage;
let engine: SearchEngine;
let isTerminating = false;

function terminateApp(): void {
  if (isTerminating) return;
  isTerminating = true;
  appDetector.stopManagedTorrServer();

  if (ruTrackerWorker && !ruTrackerWorker.isDestroyed()) {
    try {
      ruTrackerWorker.destroy();
    } catch {
      // ignore
    }
    ruTrackerWorker = undefined;
  }

  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      try {
        win.destroy();
      } catch {
        // ignore
      }
    }
  }

  app.quit();

  const forceExitTimer = setTimeout(() => {
    process.exit(0);
  }, 300);
  forceExitTimer.unref();
}

const isHttpUrl = (value: string): boolean => {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
};
const isMagnet = (value: string): boolean => /^magnet:\?xt=urn:btih:[a-z0-9]{32,64}/iu.test(value);

async function createWindow(): Promise<void> {
  const saved = storage.windowBounds;
  mainWindow = new BrowserWindow({
    width: saved?.width ?? 1440,
    height: saved?.height ?? 900,
    x: saved?.x,
    y: saved?.y,
    minWidth: 1060,
    minHeight: 680,
    backgroundColor: '#0e0e0e',
    show: false,
    title: 'MediaTorr',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    if (saved?.maximized || !saved) mainWindow?.maximize();
  });
  mainWindow.on('close', () => {
    if (!mainWindow) return;
    try {
      const bounds = mainWindow.getBounds();
      void storage.saveWindow({ ...bounds, maximized: mainWindow.isMaximized() });
    } catch {
      // ignore
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = undefined;
    terminateApp();
  });
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) await mainWindow.loadURL(devServerUrl);
  else await mainWindow.loadFile(path.join(__dirname, '../../renderer/index.html'));
}

function registerIpc(): void {
  ipcMain.handle('search:run', async (_event, request: SearchRequest) => {
    return engine.search({
      ...request,
      query: request.query.replace(/\s+/gu, ' ').trim().slice(0, 150)
    }, (progress) => {
      mainWindow?.webContents.send('search:stream', progress);
    });
  });
  ipcMain.handle('search:cancel', (_event, requestId: string) => engine.cancel(requestId));
  ipcMain.handle('settings:get', () => storage.settings);
  ipcMain.handle('settings:save', async (_event, settings: AppSettings) => storage.saveSettings(settings));
  ipcMain.handle('history:get', () => storage.history);
  ipcMain.handle('history:remove', async (_event, query: string) => storage.removeHistoryItem(query));
  ipcMain.handle('history:clear', () => storage.clearHistory());
  ipcMain.handle('providers:check', () => {
    return engine.check((state) => {
      try {
        mainWindow?.webContents.send('providers:check-stream', state);
      } catch {}
    });
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:openDataFolder', async () => { await shell.openPath(app.getPath('userData')); });
  ipcMain.handle('external:open', async (_event, url: string) => openExternal(url));
  ipcMain.handle('magnet:copy', (_event, magnet: string) => {
    if (!isMagnet(magnet)) return { ok: false, error: 'Некорректная magnet-ссылка' };
    clipboard.writeText(magnet);
    return { ok: true };
  });
  ipcMain.handle('magnet:open', async (_event, magnet: string) => {
    if (!isMagnet(magnet)) return { ok: false, error: 'Некорректная magnet-ссылка' };
    try { await shell.openExternal(magnet); return { ok: true }; } catch { return { ok: false, error: 'Не удалось передать ссылку торрент-клиенту' }; }
  });
  ipcMain.handle('magnet:resolve', async (_event, pageUrl: string) => resolveMagnetFromPage(pageUrl));
  ipcMain.handle('topic:resolveDetails', async (_event, pageUrl: string) => resolveTopicDetails(pageUrl));
  ipcMain.handle('torrent:download', (_event, url: string, title: string) => downloadTorrent(url, title));
  ipcMain.handle('torrent:openFile', async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || path.extname(filePath).toLowerCase() !== '.torrent') {
      return { ok: false, error: 'Можно открыть только файл .torrent.' };
    }
    const error = await shell.openPath(filePath);
    return error ? { ok: false, error } : { ok: true };
  });

  ipcMain.handle('rutracker:gatewayAuth', (_event, request: RuTrackerGatewayAuthRequest) => requestRuTrackerGatewayAuth(request));
  ipcMain.handle('rutracker:saveAuth', (_event, auth: { cookie?: string; username?: string; userAgent?: string }) => saveRuTrackerAuth(auth));
  ipcMain.handle('rutracker:clearAuth', () => clearRuTrackerAuth());
  ipcMain.handle('rutracker:credentials:get', () => {
    const saved = storage.rutrackerCredentials;
    if (!saved || !safeStorage.isEncryptionAvailable()) return { remember: false };
    try {
      return { remember: true, username: saved.username, password: safeStorage.decryptString(Buffer.from(saved.encryptedPassword, 'base64')) };
    } catch {
      return { remember: false };
    }
  });
  ipcMain.handle('rutracker:credentials:save', async (_event, credentials: { remember: boolean; username?: string; password?: string }) => {
    if (!credentials?.remember) {
      await storage.saveRuTrackerCredentials(undefined);
      return { ok: true };
    }
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'Защищённое хранение пароля недоступно в этой системе.' };
    if (!credentials.username?.trim() || !credentials.password) return { ok: false, error: 'Для сохранения укажите логин и пароль.' };
    try {
      const encryptedPassword = safeStorage.encryptString(credentials.password).toString('base64');
      await storage.saveRuTrackerCredentials({ username: credentials.username.trim(), encryptedPassword });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Не удалось безопасно сохранить пароль.' };
    }
  });
  ipcMain.handle('clipboard:read', () => clipboard.readText());

  ipcMain.handle('magnet:getApps', async () => appDetector.detectApps());
  ipcMain.handle('magnet:getTorrentFiles', async (_event, magnet: string, title?: string) => appDetector.getTorrentFiles(magnet, title));
  ipcMain.handle('magnet:openWith', async (_event, magnet: string, appId: string, title?: string, saveAsDefault?: boolean, series?: boolean, fileIndex?: number) => {
    if (saveAsDefault && appId) {
      await storage.saveSettings({ ...storage.settings, magnetAction: appId });
    }
    return appDetector.openMagnetWith(magnet, appId, title, series, fileIndex);
  });
  posterService.setRuTrackerPageLoader((url: string, signal?: AbortSignal) =>
    fetchRuTrackerPage(url, signal, 30000)
  );
  ipcMain.handle('poster:resolve', async (_event, title: string, year?: number, pageUrl?: string, contentType?: string) =>
    posterService.resolvePoster(title, year, pageUrl, contentType)
  );
  ipcMain.handle('ratings:resolve', async (_event, title: string, year?: number, pageUrl?: string, contentType?: string) =>
    posterService.resolveRatings(title, year, pageUrl, contentType)
  );
  ipcMain.handle('posters:testSources', async () => {
    return posterService.testBypassSources();
  });
  ipcMain.handle('gateways:test', async (_event, workerUrl?: string, backupUrl?: string): Promise<GatewayTestResult> => {
    const wUrl = (workerUrl || storage.settings.cloudflareWorkerUrl || DEFAULT_CLOUDFLARE_WORKER_URL).trim().replace(/\/+$/, '');
    const bUrl = (backupUrl || storage.settings.backupWorkerUrl || DEFAULT_BACKUP_WORKER_URL).trim().replace(/\/+$/, '');

    const result: GatewayTestResult = {
      worker: { ok: false },
      backup: { ok: false }
    };

    if (wUrl) {
      const startW = Date.now();
      try {
        const res = await fetch(`${wUrl}/health`, { signal: AbortSignal.timeout(5000) });
        result.worker = {
          ok: res.ok,
          status: res.status,
          durationMs: Date.now() - startW,
          error: res.ok ? undefined : `HTTP ${res.status}`
        };
      } catch (err: any) {
        result.worker = {
          ok: false,
          durationMs: Date.now() - startW,
          error: err.message || 'Не удалось подключиться'
        };
      }
    }

    if (bUrl) {
      const startB = Date.now();
      try {
        const pingUrl = bUrl.includes('?') ? `${bUrl}&ping=1` : `${bUrl}?ping=1`;
        const res = await fetch(pingUrl, { signal: AbortSignal.timeout(5000) });
        const text = await res.text();
        const durationMs = Date.now() - startB;
        if (res.ok) {
          result.backup = { ok: true, status: res.status, durationMs };
        } else if (res.status === 404 && text.includes('Requested function was not found')) {
          result.backup = {
            ok: false,
            status: 404,
            durationMs,
            error: 'Функция не найдена в Supabase (требуется deploy)'
          };
        } else {
          result.backup = {
            ok: false,
            status: res.status,
            durationMs,
            error: `HTTP ${res.status}`
          };
        }
      } catch (err: any) {
        result.backup = {
          ok: false,
          durationMs: Date.now() - startB,
          error: err.message || 'Не удалось подключиться'
        };
      }
    }

    return result;
  });

  ipcMain.handle('audio:transcribe', async (_event, audioData: number[]) => {
    return transcribeAudio(audioData);
  });

  ipcMain.handle('query:correct', async (_event, query: string) => {
    return autoCorrectTitle(query);
  });
}

function isCloudflareCookieName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === 'cf_clearance' || lower === '__cf_bm' || lower.startsWith('cf_chl');
}

function stripCloudflareCookies(cookieStr: string): string {
  return cookieStr
    .split(';')
    .map((p) => p.trim())
    .filter((p) => {
      const eqIdx = p.indexOf('=');
      if (eqIdx <= 0) return false;
      const name = p.slice(0, eqIdx).trim();
      return !isCloudflareCookieName(name);
    })
    .join('; ');
}

let ruTrackerSessionConfigured = false;

function getConfiguredRuTrackerSession(): Electron.Session {
  const sess = session.fromPartition('persist:rutracker');
  if (!ruTrackerSessionConfigured) {
    ruTrackerSessionConfigured = true;
    sess.setUserAgent(APP_USER_AGENT);
  }
  return sess;
}

async function syncRuTrackerCookies(cookieStr: string, sess: Electron.Session): Promise<void> {
  const { cookieHeader } = parseAndNormalizeRuTrackerCookies(cookieStr);
  const pairs = cookieHeader.split(';').map((p) => p.trim()).filter(Boolean);
  const expirationDate = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (isCloudflareCookieName(name)) {
        continue;
      }
      for (const d of ['rutracker.org', 'rutracker.net', 'rutracker.nl']) {
        try {
          await sess.cookies.set({
            url: `https://${d}`,
            domain: `.${d}`,
            name,
            value,
            path: '/',
            expirationDate
          });
        } catch {
          // ignore
        }
      }
    }
  }
}

let ruTrackerWorker: BrowserWindow | undefined;
let ruTrackerQueue: Promise<unknown> = Promise.resolve();

function runInRuTrackerQueue<T>(task: () => Promise<T>): Promise<T> {
  const next = ruTrackerQueue.then(task, task);
  ruTrackerQueue = next.catch(() => {});
  return next;
}

function getRuTrackerWorker(sess: Electron.Session): BrowserWindow {
  if (!ruTrackerWorker || ruTrackerWorker.isDestroyed()) {
    ruTrackerWorker = new BrowserWindow({
      show: true,
      skipTaskbar: true,
      x: -25000,
      y: -25000,
      width: 1024,
      height: 768,
      webPreferences: {
        session: sess,
        sandbox: true,
        images: true,
        backgroundThrottling: false
      }
    });
  }
  return ruTrackerWorker;
}

function getSignalError(signal?: AbortSignal): Error {
  if (signal?.reason && (signal.reason.name === 'TimeoutError' || String(signal.reason).toLowerCase().includes('timeout'))) {
    return new ProviderError('RuTracker timeout', 'Время ожидания ответа RuTracker истекло');
  }
  const reasonStr = String(signal?.reason?.message || signal?.reason || '');
  if (reasonStr.includes('SearchCancelled') || reasonStr.includes('Поиск отменён')) {
    return new Error('Поиск отменён');
  }
  return new ProviderError('RuTracker timeout', 'Время ожидания ответа RuTracker истекло');
}

async function fetchRuTrackerPage(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 30000
): Promise<string> {
  return runInRuTrackerQueue(async () => {
    if (signal?.aborted) throw getSignalError(signal);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const auth = storage.rutrackerAuth;
    const headers: Record<string, string> = {
      'User-Agent': auth?.userAgent || APP_USER_AGENT,
      Referer: `${new URL(url).origin}/forum/tracker.php`
    };
    if (auth?.cookie) headers.Cookie = auth.cookie;

    try {
      return await fetchViaGatewayCascade(url, { encoding: 'win1251', headers }, requestSignal);
    } catch (error) {
      if (signal?.aborted) throw getSignalError(signal);
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(
        error instanceof Error ? error.message : 'RuTracker gateway failed',
        'Не удалось получить ответ RuTracker через шлюзы. Проверьте подключение к сети и повторите поиск.'
      );
    }
  });
}

async function openExternal(url: string): Promise<{ ok: boolean; error?: string }> {
  if (!isHttpUrl(url)) return { ok: false, error: 'Можно открыть только ссылку HTTP/HTTPS' };
  try { await shell.openExternal(url); return { ok: true }; } catch { return { ok: false, error: 'Не удалось открыть ссылку' }; }
}

const magnetCache = new Map<string, string>();
const topicDetailsCache = new Map<string, import('./lib/metadata').TopicDetails>();

async function resolveTopicDetails(pageUrl: string): Promise<{ ok: boolean; details?: import('./lib/metadata').TopicDetails; error?: string }> {
  if (!isHttpUrl(pageUrl)) return { ok: false, error: 'Некорректная ссылка на страницу раздачи' };
  if (topicDetailsCache.has(pageUrl)) {
    return { ok: true, details: topicDetailsCache.get(pageUrl) };
  }
  try {
    if (pageUrl.includes('torrentkino.org')) {
      const torrentId = pageUrl.match(/#torrent-(\d+)/)?.[1];
      if (torrentId) {
        const res = await fetch(`https://torrentkino.org/api/sources/${torrentId}`, {
          headers: {
            'User-Agent': APP_USER_AGENT,
            'Referer': pageUrl.split('#')[0]
          },
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const data = (await res.json()) as { video?: string; audio?: string; magnetUrl?: string };
          const details: import('./lib/metadata').TopicDetails = {
            magnetUrl: data.magnetUrl,
            translations: []
          };
          topicDetailsCache.set(pageUrl, details);
          if (data.magnetUrl) {
            magnetCache.set(pageUrl, data.magnetUrl);
          }
          return { ok: true, details };
        }
      }
    }

    const isRuTracker = pageUrl.includes('rutracker.org');
    let html: string;
    if (isRuTracker) {
      html = await fetchRuTrackerPage(pageUrl, AbortSignal.timeout(30000));
    } else {
      html = await fetchPage(pageUrl, AbortSignal.timeout(6000), 'win1251');
    }
    const details = parseTopicHtml(html, storage.settings.customStudios);
    topicDetailsCache.set(pageUrl, details);
    if (details.magnetUrl) {
      magnetCache.set(pageUrl, details.magnetUrl);
    }
    return { ok: true, details };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить страницу раздачи' };
  }
}

async function resolveMagnetFromPage(pageUrl: string): Promise<{ ok: boolean; magnet?: string; error?: string }> {
  if (magnetCache.has(pageUrl)) {
    return { ok: true, magnet: magnetCache.get(pageUrl) };
  }
  if (pageUrl.includes('torrentkino.org')) {
    const torrentId = pageUrl.match(/#torrent-(\d+)/)?.[1];
    if (torrentId) {
      try {
        const res = await fetch(`https://torrentkino.org/api/sources/${torrentId}`, {
          headers: {
            'User-Agent': APP_USER_AGENT,
            'Referer': pageUrl.split('#')[0]
          },
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const data = (await res.json()) as { magnetUrl?: string };
          if (data?.magnetUrl) {
            magnetCache.set(pageUrl, data.magnetUrl);
            return { ok: true, magnet: data.magnetUrl };
          }
        }
      } catch (_) {}
    }
  }
  const res = await resolveTopicDetails(pageUrl);
  if (res.ok && res.details?.magnetUrl) {
    return { ok: true, magnet: res.details.magnetUrl };
  }
  return { ok: false, error: res.error || 'Magnet-ссылка не найдена на странице раздачи' };
}

async function downloadTorrent(url: string, title: string): Promise<{ ok: boolean; error?: string; path?: string }> {
  if (!isHttpUrl(url)) return { ok: false, error: 'Некорректная ссылка на торрент-файл' };
  try {
    const safeName = `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').slice(0, 120) || 'download'}.torrent`;
    const saveOptions = { title: 'Сохранить торрент-файл', defaultPath: safeName, filters: [{ name: 'Torrent', extensions: ['torrent'] }] };
    const target = mainWindow ? await dialog.showSaveDialog(mainWindow, saveOptions) : await dialog.showSaveDialog(saveOptions);
    if (target.canceled || !target.filePath) return { ok: false, error: 'Сохранение отменено' };

    const isRuTracker = url.includes('rutracker.org') || url.includes('rutracker.net') || url.includes('rutracker.nl');
    const headers: Record<string, string> = {};
    let response: Response | undefined;

    const isBypassActive = Boolean(getGatewayConfig().bypassBlocking);
    const isBlocked = isKnownBlockedTracker(url);

    if (isRuTracker) {
      const config = getGatewayConfig();
      const gateways = [
        config.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL,
        config.backupWorkerUrl?.trim() || DEFAULT_BACKUP_WORKER_URL
      ].filter((gateway, index, all) => gateway && all.indexOf(gateway) === index);
      const auth = storage.rutrackerAuth;
      headers['User-Agent'] = auth?.userAgent || APP_USER_AGENT;
      headers['X-User-Agent'] = headers['User-Agent'];
      headers['Referer'] = 'https://rutracker.org/forum/index.php';
      headers['X-Referer'] = headers['Referer'];
      if (auth?.cookie) {
        headers['Cookie'] = auth.cookie;
        headers['X-Cookie'] = auth.cookie;
      }

      let lastError: unknown;
      for (const gateway of gateways) {
        try {
          const proxyUrl = `${gateway.replace(/\/+$/, '')}/?url=${encodeURIComponent(url)}&encoding=raw`;
          const candidate = await fetch(proxyUrl, {
            headers,
            signal: AbortSignal.timeout(gateway.includes('supabase.co') ? 28000 : 10000)
          });
          if (candidate.ok) {
            response = candidate;
            break;
          }
          lastError = new Error(`HTTP ${candidate.status}`);
        } catch (error) {
          lastError = error;
        }
      }
      if (!response) throw lastError instanceof Error ? lastError : new Error('Шлюзы RuTracker недоступны');
    } else if (isBypassActive && isBlocked) {
      const worker = getGatewayConfig().cloudflareWorkerUrl || DEFAULT_CLOUDFLARE_WORKER_URL;
      const proxyUrl = `${worker.replace(/\/+$/, '')}/?url=${encodeURIComponent(url)}&encoding=raw`;
      response = await fetch(proxyUrl, { headers: { 'User-Agent': APP_USER_AGENT }, signal: AbortSignal.timeout(15_000) });
    } else {
      response = await fetch(url, { headers: { 'User-Agent': APP_USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    }

    if (!response.ok) throw new Error(`Сервер вернул HTTP ${response.status}`);

    const contentLength = Number(response.headers.get('content-length') || '0');
    if (!response.ok || (contentLength && contentLength > 20 * 1024 * 1024)) throw new Error('Недопустимый ответ сервера');
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length || data.length > 20 * 1024 * 1024 || data[0] !== 0x64) throw new Error('Сервер вернул не торрент-файл');
    await writeFile(target.filePath, data);
    return { ok: true, path: target.filePath };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить торрент-файл' };
  }
}

/** Helper: returns true if the cookie indicates a logged-in RuTracker session. */
function isRuTrackerLoginCookie(c: Electron.Cookie): boolean {
  if (c.name === 'bb_data' && c.value && c.value.length > 5) return true;
  if (c.name === 'bb_session' && c.value && c.value.length > 10) return true;
  return false;
}

async function requestRuTrackerGatewayAuth(
  request: RuTrackerGatewayAuthRequest
): Promise<RuTrackerGatewayAuthResponse> {
  const config = getGatewayConfig();
  const gateways = [
    { url: config.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL },
    { url: config.backupWorkerUrl?.trim() || DEFAULT_BACKUP_WORKER_URL }
  ].filter((gateway, index, all) => gateway.url && all.findIndex((candidate) => candidate.url === gateway.url) === index);

  let lastMessage = 'Не удалось связаться со шлюзом авторизации';
  for (let round = 0; round < 3; round++) {
    for (const gateway of gateways) {
      try {
        const response = await fetch(`${gateway.url.replace(/\/+$/, '')}/rutracker/auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(request),
          // Supabase Edge relays auth through Cloudflare and can take ~20s on a cold/slow request.
          signal: AbortSignal.timeout(gateway.url.includes('supabase.co') ? 28000 : 5000)
        });
        const data = await response.json().catch(() => null) as RuTrackerGatewayAuthResponse | null;
        if (response.status >= 500) {
          lastMessage = data?.message || data?.errorMessage || `Ошибка шлюза HTTP ${response.status}`;
          continue;
        }
        if (data?.status) {
          const message = data.message || data.errorMessage || '';
          if (data.status === 'error' && isRuTrackerCredentialRejection(message)) {
            return { ...data, message: 'Неверный логин или пароль RuTracker. Проверьте введённые данные.' };
          }
          // A valid gateway response (including a captcha or rejected login) is not a transport failure.
          return data;
        }
        lastMessage = `Некорректный ответ шлюза авторизации (HTTP ${response.status})`;
      } catch (error) {
        lastMessage = error instanceof Error ? error.message : lastMessage;
      }
    }
    if (round < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (round + 1)));
  }
  return { status: 'error', message: `Не удалось связаться со шлюзами RuTracker после 3 попыток. ${lastMessage}` };
}

function isRuTrackerCredentialRejection(message: string): boolean {
  return /неверн.{0,25}(логин|парол)|логин.{0,30}парол|wrong\s+(?:username|login|password)|invalid\s+(?:username|login|password)|username.{0,20}password/iu.test(message);
}

async function openRuTrackerCloudflareWindow(
  rutrackerSession: Electron.Session,
  url = 'https://rutracker.org/forum/index.php'
): Promise<{ ok: boolean; html?: string }> {
  return new Promise((resolve) => {
    let resolved = false;
    let pollTimer: NodeJS.Timeout | undefined;

    const cfWin = new BrowserWindow({
      width: 640,
      height: 580,
      center: true,
      title: 'Проверка безопасности Cloudflare — RuTracker',
      icon: path.join(__dirname, '../../build/icon.png'),
      autoHideMenuBar: true,
      webPreferences: {
        session: rutrackerSession,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });

    cfWin.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) {
        void cfWin.loadURL(url, { userAgent: APP_USER_AGENT });
      }
      return { action: 'deny' };
    });

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
    };

    const checkPassed = async () => {
      if (resolved || cfWin.isDestroyed()) return;
      try {
        const currentUrl = cfWin.webContents.getURL() || '';
        const title = (cfWin.getTitle() || '').toLowerCase();
        const isChallenging =
          !currentUrl.includes('rutracker') ||
          title.includes('момент') ||
          title.includes('moment') ||
          title.includes('cloudflare');

        if (!isChallenging) {
          const html = await cfWin.webContents.executeJavaScript('document.documentElement.outerHTML').catch(() => '');
          if (html && !html.includes('Just a moment...') && !html.includes('Один момент…') && !html.includes('challenge-running')) {
            resolved = true;
            cleanup();
            if (!cfWin.isDestroyed()) {
              cfWin.close();
            }
            resolve({ ok: true, html });
          }
        }
      } catch {
        // ignore
      }
    };

    cfWin.webContents.on('did-finish-load', () => void checkPassed());
    cfWin.webContents.on('did-navigate', () => void checkPassed());
    pollTimer = setInterval(() => void checkPassed(), 500);

    cfWin.on('close', () => {
      cleanup();
      if (!resolved) {
        resolved = true;
        resolve({ ok: false });
      }
    });

    void cfWin.loadURL(url, { userAgent: APP_USER_AGENT });
  });
}

async function openRuTrackerLoginWindow(): Promise<{ ok: boolean; username?: string; error?: string }> {
  const rutrackerSession = getConfiguredRuTrackerSession();
  return new Promise((resolve) => {
    let resolved = false;
    let pollTimer: NodeJS.Timeout | undefined;

    const authWin = new BrowserWindow({
      width: 1040,
      height: 780,
      center: true,
      title: 'Вход в RuTracker.org',
      icon: path.join(__dirname, '../../build/icon.png'),
      autoHideMenuBar: true,
      webPreferences: {
        session: rutrackerSession,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });

    authWin.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) {
        void authWin.loadURL(url, { userAgent: APP_USER_AGENT });
      }
      return { action: 'deny' };
    });

    const cleanup = () => {
      rutrackerSession.cookies.removeListener('changed', cookieListener);
      if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; }
    };

    const finishSuccess = async (username?: string, foundCookies?: Electron.Cookie[]) => {
      if (resolved) return;
      resolved = true;
      cleanup();

      if (ruTrackerWorker && !ruTrackerWorker.isDestroyed()) {
        ruTrackerWorker.destroy();
        ruTrackerWorker = undefined;
      }

      let detectedUser = username;
      if (!detectedUser && !authWin.isDestroyed()) {
        try {
          detectedUser = await authWin.webContents.executeJavaScript(
            `document.querySelector('#logged-in-username')?.innerText || document.querySelector('a[href*="profile.php?mode=viewprofile"]')?.innerText || document.querySelector('#top-nav a.bold')?.innerText || undefined`
          );
        } catch {
          // ignore
        }
      }

      const allCookies = foundCookies || (await rutrackerSession.cookies.get({}));
      const cookieString = allCookies
        .filter((c) => (c.domain || '').includes('rutracker') && !isCloudflareCookieName(c.name))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');

      const resolvedUser = detectedUser?.trim() || 'Пользователь RuTracker';
      if (ruTrackerWorker && !ruTrackerWorker.isDestroyed()) {
        ruTrackerWorker.destroy();
        ruTrackerWorker = undefined;
      }
      await storage.setRuTrackerAuth({
        authorized: true,
        cookie: cookieString,
        username: resolvedUser
      });

      if (!authWin.isDestroyed()) {
        authWin.close();
      }
      resolve({ ok: true, username: resolvedUser });
    };

    const checkAndFinish = async () => {
      if (resolved || authWin.isDestroyed()) return;
      try {
        const cookies = await rutrackerSession.cookies.get({});
        const hasLoginCookie = cookies.some((c) => isRuTrackerLoginCookie(c));
        const currentUrl = authWin.webContents.getURL() || '';
        const notOnLoginPage = !currentUrl.includes('login.php') && currentUrl.includes('rutracker');

        let domInfo: { text?: string | null; hasLogout?: boolean } | null = null;
        try {
          domInfo = await authWin.webContents.executeJavaScript(`(() => {
            const el = document.querySelector('#logged-in-username')
              || document.querySelector('a[href*="profile.php?mode=viewprofile"]');
            const hasLogout = Boolean(document.querySelector('a[href*="login.php?logout=1"], input[name="logout"], #logout-link'));
            return { text: el?.innerText?.trim() || null, hasLogout };
          })()`);
        } catch {
          // ignore
        }

        if ((domInfo?.text || domInfo?.hasLogout) && hasLoginCookie && notOnLoginPage) {
          await finishSuccess(domInfo?.text || undefined, cookies);
        }
      } catch {
        // ignore
      }
    };

    const cookieListener = (_event: Electron.Event, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
      if (!removed && isRuTrackerLoginCookie(cookie)) {
        void checkAndFinish();
      }
    };

    rutrackerSession.cookies.on('changed', cookieListener);
    authWin.webContents.on('did-finish-load', () => void checkAndFinish());
    authWin.webContents.on('did-navigate', () => void checkAndFinish());
    authWin.webContents.on('did-navigate-in-page', () => void checkAndFinish());
    pollTimer = setInterval(() => void checkAndFinish(), 1000);

    // On window close: check cookies one last time
    authWin.on('close', () => {
      cleanup();
      if (!resolved) {
        rutrackerSession.cookies.get({}).then(async (cookies) => {
          const found = cookies.some((c) => isRuTrackerLoginCookie(c));
          const currentUrl = authWin.webContents.getURL() || '';
          const loggedIn = await authWin.webContents.executeJavaScript(`Boolean(
            document.querySelector('#logged-in-username, a[href*="profile.php?mode=viewprofile"]')
            || document.querySelector('a[href*="login.php?logout=1"], input[name="logout"], #logout-link')
          )`).catch(() => false);
          if (found && loggedIn && currentUrl.includes('rutracker') && !currentUrl.includes('login.php')) {
            await finishSuccess(undefined, cookies);
          } else {
            resolved = true;
            resolve({ ok: false, error: 'Окно закрыто. Авторизация не была завершена.' });
          }
        }).catch(() => {
          resolved = true;
          resolve({ ok: false, error: 'Окно закрыто.' });
        });
      }
    });

    void authWin.loadURL('https://rutracker.org/forum/login.php', { userAgent: APP_USER_AGENT });
  });
}

async function saveRuTrackerAuth(auth: { cookie?: string; username?: string; userAgent?: string }): Promise<{ ok: boolean; username?: string; error?: string }> {
  if (!auth.cookie?.trim()) {
    return { ok: false, error: 'Укажите строку Cookie' };
  }
  const parsed = parseAndNormalizeRuTrackerCookies(auth.cookie);
  if (!parsed.cookieHeader) {
    return { ok: false, error: 'Не удалось распознать формат Cookie.' };
  }

  const sessionCookie = parsed.cookieHeader;

  let detectedUser = auth.username?.trim();
  let html: string | undefined;

  try {
    html = await fetchViaGatewayCascade('https://rutracker.org/forum/index.php', {
      encoding: 'win1251',
      headers: {
        Cookie: sessionCookie,
        'User-Agent': auth.userAgent || APP_USER_AGENT,
        Referer: 'https://rutracker.org/forum/index.php'
      }
    }, AbortSignal.timeout(26000));
  } catch (err: any) {
    const msg = String(err?.message || 'ошибка сети');
    return { ok: false, error: `Не удалось проверить сессию RuTracker через шлюз: ${msg}. Cookies не сохранены.` };
  }

  if (!html || html.includes('challenge-running') || html.includes('Just a moment...') || html.includes('Один момент…')) {
    return { ok: false, error: 'RuTracker не подтвердил проверку Cloudflare. Cookies не сохранены.' };
  }

  const $ = cheerio.load(html);
  const userEl = $('#logged-in-username, a[href*="profile.php?mode=viewprofile"]').first();
  const name = userEl.text().trim();
  const hasLogout = Boolean($('a[href*="login.php?logout=1"], input[name="logout"], #logout-link').length);
  if (name) detectedUser = name;
  if (html.includes('login_username') && !hasLogout && !name) {
    return {
      ok: false,
      error: 'Вставленные cookies недействительны или устарели. Выполните вход в RuTracker и скопируйте свежие cookies.'
    };
  }
  if (!name && !hasLogout) {
    return { ok: false, error: 'RuTracker не подтвердил авторизацию. Cookies не сохранены.' };
  }

  const resolvedUser = detectedUser || 'Пользователь RuTracker';

  await storage.setRuTrackerAuth({
    authorized: true,
    cookie: sessionCookie,
    username: resolvedUser,
    userAgent: auth.userAgent || APP_USER_AGENT
  });

  return { ok: true, username: resolvedUser };
}

async function clearRuTrackerAuth(): Promise<void> {
  const rutrackerSession = getConfiguredRuTrackerSession();
  if (ruTrackerWorker && !ruTrackerWorker.isDestroyed()) {
    ruTrackerWorker.destroy();
    ruTrackerWorker = undefined;
  }
  try {
    await rutrackerSession.clearStorageData({ storages: ['cookies'] });
  } catch {
    // ignore
  }
  await storage.clearRuTrackerAuth();
}

app.whenReady().then(async () => {
  app.setAppUserModelId('ru.torrentnavigator.app');
  Menu.setApplicationMenu(null);
  storage = new LocalStorage(app.getPath('userData'));
  await storage.load();

  const rutrackerSession = getConfiguredRuTrackerSession();

  if (storage.rutrackerAuth?.cookie) {
    await syncRuTrackerCookies(storage.rutrackerAuth.cookie, rutrackerSession);
  }

  engine = new SearchEngine(
    [
      new RutorProvider(),
      new NnmClubProvider(),
      new MegapeerProvider(),
      new TorrentKinoProvider(),
      new RutrackerProvider(
        () => storage.rutrackerAuth,
        () => (url: string, init?: RequestInit) => rutrackerSession.fetch(url, init),
        (url: string, signal?: AbortSignal) => fetchRuTrackerPage(url, signal)
      )
    ],
    () => storage.settings,
    (query) => { void storage.addHistory(query); },
    (title, year, pageUrl, contentType) => posterService.resolvePoster(title, year, pageUrl, contentType),
    (title, year, pageUrl, contentType) => posterService.getCachedPoster(title, year, pageUrl, contentType)
  );

  registerIpc();
  await createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow(); });
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
});

app.on('before-quit', () => {
  terminateApp();
});

app.on('will-quit', () => {
  terminateApp();
});

app.on('window-all-closed', () => {
  terminateApp();
});
