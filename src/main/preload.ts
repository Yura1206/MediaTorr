import { contextBridge, ipcRenderer } from 'electron';
import type { AppSettings, RendererApi, RuTrackerGatewayAuthRequest, SearchRequest } from '../shared/types';

const api: RendererApi = {
  search: (request: SearchRequest) => ipcRenderer.invoke('search:run', request),
  cancelSearch: (requestId: string) => ipcRenderer.invoke('search:cancel', requestId),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke('settings:save', settings),
  getHistory: () => ipcRenderer.invoke('history:get'),
  removeHistoryItem: (query: string) => ipcRenderer.invoke('history:remove', query),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  checkProviders: () => ipcRenderer.invoke('providers:check'),
  openExternal: (url: string) => ipcRenderer.invoke('external:open', url),
  copyMagnet: (magnet: string) => ipcRenderer.invoke('magnet:copy', magnet),
  openMagnet: (magnet: string) => ipcRenderer.invoke('magnet:open', magnet),
  resolveMagnet: (pageUrl: string) => ipcRenderer.invoke('magnet:resolve', pageUrl),
  resolveTopicDetails: (pageUrl: string) => ipcRenderer.invoke('topic:resolveDetails', pageUrl),
  downloadTorrent: (url: string, title: string) => ipcRenderer.invoke('torrent:download', url, title),
  openTorrentFile: (filePath: string) => ipcRenderer.invoke('torrent:openFile', filePath),
  openDataFolder: () => ipcRenderer.invoke('app:openDataFolder'),
  version: () => ipcRenderer.invoke('app:version'),
  requestRuTrackerAuth: (request: RuTrackerGatewayAuthRequest) => ipcRenderer.invoke('rutracker:gatewayAuth', request),
  saveRuTrackerAuth: (auth: { cookie?: string; username?: string; userAgent?: string }) => ipcRenderer.invoke('rutracker:saveAuth', auth),
  clearRuTrackerAuth: () => ipcRenderer.invoke('rutracker:clearAuth'),
  getRuTrackerCredentials: () => ipcRenderer.invoke('rutracker:credentials:get'),
  saveRuTrackerCredentials: (credentials) => ipcRenderer.invoke('rutracker:credentials:save', credentials),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  getDetectedApps: () => ipcRenderer.invoke('magnet:getApps'),
  getTorrentFiles: (magnet: string, title?: string) => ipcRenderer.invoke('magnet:getTorrentFiles', magnet, title),
  openMagnetWith: (magnetUrl: string, appId: string, title?: string, saveAsDefault?: boolean, series?: boolean, fileIndex?: number) =>
    ipcRenderer.invoke('magnet:openWith', magnetUrl, appId, title, saveAsDefault, series, fileIndex),
  resolvePoster: (title: string, year?: number, pageUrl?: string, contentType?: string) =>
    ipcRenderer.invoke('poster:resolve', title, year, pageUrl, contentType),
  resolveRatings: (title: string, year?: number, pageUrl?: string, contentType?: string) =>
    ipcRenderer.invoke('ratings:resolve', title, year, pageUrl, contentType),
  testGateways: (workerUrl?: string, backupUrl?: string) =>
    ipcRenderer.invoke('gateways:test', workerUrl, backupUrl),
  testPosterSources: () =>
    ipcRenderer.invoke('posters:testSources'),
  transcribeAudio: (audioData: number[]) =>
    ipcRenderer.invoke('audio:transcribe', audioData),
  correctQuery: (query: string) =>
    ipcRenderer.invoke('query:correct', query),
  onSearchStream: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: import('../shared/types').SearchStreamPayload) => callback(payload);
    ipcRenderer.on('search:stream', handler);
    return () => { ipcRenderer.removeListener('search:stream', handler); };
  },
  onProviderCheckStream: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: import('../shared/types').ProviderState) => callback(state);
    ipcRenderer.on('providers:check-stream', handler);
    return () => { ipcRenderer.removeListener('providers:check-stream', handler); };
  }
};

contextBridge.exposeInMainWorld('torrentApi', api);
