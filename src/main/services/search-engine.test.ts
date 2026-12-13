import { describe, expect, it } from 'vitest';
import type { AppSettings, TorrentResult } from '../../shared/types';
import { SearchEngine } from './search-engine';
import { ProviderError, type TorrentProvider } from '../providers/provider';

const settings: AppSettings = { showUnconfirmedLanguage: true, customStudios: [], qualityAliases: [], providers: [{ id: 'good', name: 'Хороший', enabled: true }, { id: 'bad', name: 'Плохой', enabled: true }] };
const result = (id: string, providerId = 'good', seeds = 1): TorrentResult => ({ id, providerId, providerName: providerId, rawTitle: 'Тестовый фильм (2024) 1080p DUB', title: 'Тестовый фильм', alternativeTitles: [], year: 2024, contentType: 'movie', resolution: '1080p', dynamicRange: 'unknown', studios: [], languageStatus: 'confirmed', sizeLabel: 'Не указано', seeds, pageUrl: 'https://example.test', relevance: 1000 });

describe('поисковый движок', () => {
  it('объединяет результаты и сохраняет доступный источник при ошибке другого', async () => {
    const good: TorrentProvider = { id: 'good', name: 'Хороший', check: async () => {}, search: async () => [result('good:1'), result('good:2', 'good', 5), result('good:1')] };
    const bad: TorrentProvider = { id: 'bad', name: 'Плохой', check: async () => { throw new Error('timeout'); }, search: async () => { throw new Error('timeout'); } };
    const engine = new SearchEngine([good, bad], () => settings, () => {});
    const response = await engine.search({ requestId: 'request-1', query: 'тестовый фильм', exact: true, contentType: 'all' });
    expect(response.results).toHaveLength(2);
    expect(response.results.map((r) => r.id)).toEqual(['good:1', 'good:2']);
    expect(response.providerStates.find((item) => item.id === 'bad')?.status).toBe('error');
  });
  it('отменяет активный запрос и не возвращает поздние данные', async () => {
    const slow: TorrentProvider = { id: 'good', name: 'Хороший', check: async () => {}, search: ({ signal }) => new Promise<TorrentResult[]>((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); setTimeout(() => resolve([result('slow:1')]), 50); }) };
    const engine = new SearchEngine([slow], () => ({ ...settings, providers: [settings.providers[0]] }), () => {});
    const pending = engine.search({ requestId: 'cancel-me', query: 'тестовый фильм', exact: false, contentType: 'all' });
    engine.cancel('cancel-me');
    await expect(pending).resolves.toMatchObject({ cancelled: true, results: [] });
  });
  it('исключает из выдачи раздачи с 0 сидами', async () => {
    const provider: TorrentProvider = {
      id: 'good',
      name: 'Хороший',
      check: async () => {},
      search: async () => [result('good:1', 'good', 0), result('good:2', 'good', 3)]
    };
    const engine = new SearchEngine([provider], () => settings, () => {});
    const response = await engine.search({ requestId: 'req-seeds', query: 'тестовый фильм', exact: false, contentType: 'all' });
    expect(response.results).toHaveLength(1);
    expect(response.results[0].id).toBe('good:2');
  });
  it('синхронизирует постеры для первой страницы выдачи', async () => {
    const provider: TorrentProvider = {
      id: 'good',
      name: 'Хороший',
      check: async () => {},
      search: async () => [result('good:1', 'good', 10), result('good:2', 'good', 5)]
    };
    const resolver = async (title: string) => `https://posters.test/${encodeURIComponent(title)}.jpg`;
    const engine = new SearchEngine([provider], () => settings, () => {}, resolver);
    const response = await engine.search({ requestId: 'req-posters', query: 'тестовый фильм', exact: false, contentType: 'all' });
    expect(response.results).toHaveLength(2);
    expect(response.results[0].poster).toBe('https://posters.test/%D0%A2%D0%B5%D1%81%D1%82%D0%BE%D0%B2%D1%8B%D0%B9%20%D1%84%D0%B8%D0%BB%D1%8C%D0%BC.jpg');
    expect(response.results[1].poster).toBe('https://posters.test/%D0%A2%D0%B5%D1%81%D1%82%D0%BE%D0%B2%D1%8B%D0%B9%20%D1%84%D0%B8%D0%BB%D1%8C%D0%BC.jpg');
  });
  it('повторяет сбой шлюза RuTracker два раза, не задерживая другие источники', async () => {
    let attempts = 0;
    const rutracker: TorrentProvider = {
      id: 'rutracker', name: 'RuTracker', check: async () => {},
      search: async () => { attempts++; if (attempts < 3) throw new ProviderError('All gateways unavailable', 'Оба шлюза не отвечают'); return [result('rutracker:1', 'rutracker')]; }
    };
    const other: TorrentProvider = { id: 'good', name: 'Хороший', check: async () => {}, search: async () => [result('good:1')] };
    const engine = new SearchEngine([rutracker, other], () => ({ ...settings, providers: [{ id: 'rutracker', name: 'RuTracker', enabled: true }, ...settings.providers] }), () => {});
    const response = await engine.search({ requestId: 'retry-gateway', query: 'тестовый фильм', exact: false, contentType: 'all' });
    expect(attempts).toBe(3);
    expect(response.results.map((item) => item.id)).toContain('rutracker:1');
    expect(response.results.map((item) => item.id)).toContain('good:1');
  });
  it('не повторяет ошибки авторизации RuTracker как сетевые сбои шлюза', async () => {
    let attempts = 0;
    const rutracker: TorrentProvider = {
      id: 'rutracker', name: 'RuTracker', check: async () => {},
      search: async () => { attempts++; throw new ProviderError('Authentication failed', 'Не авторизован в RuTracker'); }
    };
    const engine = new SearchEngine([rutracker], () => ({ ...settings, providers: [{ id: 'rutracker', name: 'RuTracker', enabled: true }] }), () => {});
    await engine.search({ requestId: 'no-auth-retry', query: 'тестовый фильм', exact: false, contentType: 'all' });
    expect(attempts).toBe(1);
  });
  it('при проверке источников повторяет сетевой сбой RuTracker до трёх попыток', async () => {
    let attempts = 0;
    const rutracker: TorrentProvider = {
      id: 'rutracker', name: 'RuTracker',
      check: async () => { attempts++; if (attempts < 3) throw new ProviderError('All gateways unavailable', 'Шлюзы не отвечают'); },
      search: async () => []
    };
    const engine = new SearchEngine([rutracker], () => settings, () => {});
    const states = await engine.check();
    expect(attempts).toBe(3);
    expect(states[0].status).toBe('ok');
  });
  it('при дозагрузке находит раздачи по названию, хотя год и сезон добавлены в поисковую фразу', async () => {
    const release: TorrentResult = { ...result('series:1', 'good'), contentType: 'series', rawTitle: 'Тестовый фильм (2024) S01 1080p DUB' };
    const provider: TorrentProvider = { id: 'good', name: 'Хороший', check: async () => {}, search: async () => [release] };
    const engine = new SearchEngine([provider], () => settings, () => {});
    const response = await engine.search({ requestId: 'supplemental-filter', query: 'Тестовый фильм 2024 первый сезон', exact: false, contentType: 'all', recordHistory: false });
    expect(response.results.map((item) => item.id)).toEqual(['series:1']);
  });
  it('не повторяет проверку RuTracker при ошибке авторизации, которая не является сетевой', async () => {
    let attempts = 0;
    const rutracker: TorrentProvider = {
      id: 'rutracker', name: 'RuTracker',
      check: async () => { attempts++; throw new ProviderError('RuTracker not authorized', 'Требуется авторизация'); },
      search: async () => []
    };
    const engine = new SearchEngine([rutracker], () => settings, () => {});
    const states = await engine.check();
    expect(attempts).toBe(1);
    expect(states[0].status).toBe('error');
  });
});
