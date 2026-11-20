import type { AppSettings, ProviderState, SearchRequest, SearchResponse, TorrentResult } from '../../shared/types';
import { exactTitleMatches, isVideoRelease, normaliseText, normalTitleMatches } from '../lib/metadata';
import { ProviderError, type TorrentProvider } from '../providers/provider';

export type SearchProgressCallback = (payload: {
  requestId: string;
  batch: TorrentResult[];
  providerState: ProviderState;
}) => void;

export type PosterResolver = (title: string, year?: number, pageUrl?: string, contentType?: string) => Promise<string | null>;
export type CachedPosterGetter = (title: string, year?: number, pageUrl?: string, contentType?: string) => string | null | undefined;

export class SearchEngine {
  private readonly active = new Map<string, AbortController>();
  constructor(
    private readonly providers: TorrentProvider[],
    private readonly settings: () => AppSettings,
    private readonly addHistory: (query: string) => void,
    private readonly posterResolver?: PosterResolver,
    private readonly cachedPoster?: CachedPosterGetter
  ) {}

  async search(request: SearchRequest, onProgress?: SearchProgressCallback): Promise<SearchResponse> {
    this.cancel(request.requestId);
    const controller = new AbortController();
    this.active.set(request.requestId, controller);
    const saved = this.settings();
    const configured = this.providers.map((provider): { provider: TorrentProvider; state: ProviderState } => {
      const savedProvider = saved.providers.find((item) => item.id === provider.id);
      const enabled = savedProvider?.enabled ?? true;
      const reason = 'reason' in provider && typeof provider.reason === 'string' ? provider.reason : savedProvider?.note;
      return {
        provider,
        state: {
          id: provider.id,
          name: provider.name,
          enabled,
          status: enabled ? 'searching' : 'disabled',
          message: enabled ? undefined : reason,
          requiresAuth: savedProvider?.requiresAuth,
          authorized: savedProvider?.authorized
        }
      };
    });
    try {
      const work = configured.filter(({ state }) => state.enabled).map(async ({ provider, state }) => {
        try {
          const results = await provider.search({
            query: request.query,
            page: request.page ?? 0,
            signal: controller.signal,
            customStudios: saved.customStudios,
            qualityAliases: saved.qualityAliases,
            rutrackerAuth: saved.rutrackerAuth
          });
          state.status = 'ok';
          state.received = results.length;
          const matches = results.filter((item) => {
            if ((item.seeds ?? 0) < 1) return false;
            if (!isVideoRelease(item.rawTitle)) return false;
            const titleMatches = request.exact
              ? exactTitleMatches(request.query, item)
              : normalTitleMatches(request.query, item);
            return titleMatches && (request.contentType === 'all' || item.contentType === request.contentType);
          });

          if (this.cachedPoster) {
            for (const item of matches) {
              if (!item.poster) {
                const cached = this.cachedPoster(item.title, item.year, item.pageUrl, item.contentType);
                if (cached) {
                  item.poster = cached;
                }
              }
            }
          }

          if (!controller.signal.aborted) {
            onProgress?.({
              requestId: request.requestId,
              batch: matches,
              providerState: { ...state }
            });
          }
          return results;
        } catch (error) {
          if (controller.signal.aborted) throw error;
          state.status = 'error';
          state.message = error instanceof Error ? error.message : 'Неизвестная ошибка';
          if (!controller.signal.aborted) {
            onProgress?.({
              requestId: request.requestId,
              batch: [],
              providerState: { ...state }
            });
          }
          return [];
        }
      });
      const settled = await Promise.allSettled(work);
      if (controller.signal.aborted) return { requestId: request.requestId, results: [], providerStates: configured.map(({ state }) => state), cancelled: true };
      const all = settled.flatMap((item) => item.status === 'fulfilled' ? item.value : []);
      const matches = all.filter((item) => {
        if ((item.seeds ?? 0) < 1) return false;
        if (!isVideoRelease(item.rawTitle)) return false;
        const titleMatches = request.exact
          ? exactTitleMatches(request.query, item)
          : normalTitleMatches(request.query, item);
        return titleMatches && (request.contentType === 'all' || item.contentType === request.contentType);
      });
      const deduped = deduplicate(matches);

      // Синхронизация постеров первой страницы (первые 48 карточек):
      // Чтобы раздачи и постеры в режиме таблицы и сетки появлялись одновременно без задержек!
      if (this.posterResolver && deduped.length > 0 && !controller.signal.aborted) {
        try {
          const firstPageItems = deduped.slice(0, 48);
          const titlesToResolve = new Map<string, { title: string; year?: number; contentType?: string }>();

          for (const item of firstPageItems) {
            if (!item.poster && item.title) {
              const key = `${item.title.toLowerCase().trim()}:${item.year ?? ''}:${item.contentType ?? ''}`;
              if (!titlesToResolve.has(key)) {
                titlesToResolve.set(key, { title: item.title, year: item.year, contentType: item.contentType });
              }
              // Охватываем все видимые карточки первого экрана (16 карточек в 2 ряда) с запасом
              if (titlesToResolve.size >= 24) break;
            }
          }

          // Добавляем поисковый запрос (например, "Властелин колец" или "Гарри Поттер"), если еще не включен
          if (request.query.trim() && titlesToResolve.size < 24) {
            const queryKey = request.query.toLowerCase().trim();
            if (!Array.from(titlesToResolve.keys()).some((k) => k.startsWith(queryKey))) {
              titlesToResolve.set(queryKey, {
                title: request.query.trim(),
                year: undefined,
                contentType: request.contentType !== 'all' ? request.contentType : undefined
              });
            }
          }

          if (titlesToResolve.size > 0) {
            const resolveTasks = Array.from(titlesToResolve.entries()).map(async ([key, info]) => {
              try {
                const poster = await this.posterResolver!(info.title, info.year, undefined, info.contentType);
                if (poster) {
                  const normInfo = normaliseText(info.title);
                  for (const item of deduped) {
                    if (!item.poster) {
                      const itemKey = `${item.title.toLowerCase().trim()}:${item.year ?? ''}:${item.contentType ?? ''}`;
                      if (itemKey === key || normaliseText(item.title) === normInfo || item.title.toLowerCase().trim() === info.title.toLowerCase().trim()) {
                        item.poster = poster;
                      }
                    }
                  }
                }
              } catch {
                // ignore
              }
            });

            // Жесткий лимит ожидания 1200 мс, чтобы поиск никогда не зависал и выдавал раздачи мгновенно!
            await Promise.race([
              Promise.all(resolveTasks),
              new Promise((resolve) => setTimeout(resolve, 1200))
            ]);
          }
        } catch {
          // ignore
        }
      }

      if ((request.page ?? 0) === 0) this.addHistory(request.query);
      return { requestId: request.requestId, results: deduped, providerStates: configured.map(({ state }) => state), hasMore: all.length > 0 };
    } finally {
      this.active.delete(request.requestId);
    }
  }

  cancel(requestId: string): void {
    this.active.get(requestId)?.abort(new Error('SearchCancelled'));
    this.active.delete(requestId);
  }

  async check(onProgress?: (state: ProviderState) => void): Promise<ProviderState[]> {
    return Promise.all(this.providers.map(async (provider) => {
      try {
        const timeoutMs = provider.id === 'rutracker' ? 12_000 : 6_000;
        const signal = AbortSignal.timeout(timeoutMs);
        await provider.check(signal);
        const state: ProviderState = { id: provider.id, name: provider.name, enabled: true, status: 'ok' as const };
        onProgress?.(state);
        return state;
      } catch (error) {
        const message = error instanceof ProviderError
          ? error.userMessage
          : (error instanceof Error ? error.message : 'Неизвестная ошибка');
        const state: ProviderState = { id: provider.id, name: provider.name, enabled: true, status: 'error' as const, message };
        onProgress?.(state);
        return state;
      }
    }));
  }
}

function deduplicate(results: TorrentResult[]): TorrentResult[] {
  const seen = new Set<string>();
  const unique: TorrentResult[] = [];
  for (const result of results) {
    const key = result.id || `${result.providerId}:${result.providerItemId ?? result.pageUrl}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(result);
    }
  }
  return unique;
}
