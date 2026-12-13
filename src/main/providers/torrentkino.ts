import type { TorrentResult } from '../../shared/types';
import {
  correlateSeasonAndYear,
  detectContentType,
  extractDnFromMagnet,
  extractExplicitDynamicRange,
  extractDynamicRange,
  extractTorrentNames,
  extractDynamicRangeSignals,
  extractResolution,
  extractSeason,
  extractSeasons,
  formatBytes,
  isVideoRelease,
  parseSizeBytes,
  relevanceFor,
  titleFromRelease
} from '../lib/metadata';
import { APP_USER_AGENT, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

const BASE_URL = 'https://torrentkino.org';

// This release's API and root folder omit the HDR tag, despite its video being HDR.
// Keep the correction scoped to the stable TorrentKino torrent ID instead of treating
// every 4K/10-bit release as HDR (which would mislabel SDR encodes).
const KNOWN_HDR_TORRENT_IDS = new Set(['504785389']);

interface SearchItem {
  kinopoiskId?: string;
  slug: string;
  title: string;
  originalTitle?: string;
  year?: number;
  contentType?: string;
  releaseYears?: Array<{ start?: number | null; end?: number | null }>;
}

interface SearchResponse {
  results?: SearchItem[];
}

interface RawTorrentItem {
  id: number;
  quality?: string;
  qualityLabel?: string;
  size?: string;
  seeds?: number;
  peers?: number;
  translation?: string;
  seasonStart?: number | null;
  seasonEnd?: number | null;
  episodeStart?: number | null;
  episodeEnd?: number | null;
  episodesTotal?: number | null;
  sortedStudios?: string[];
  torrentPath?: string;
}

export class TorrentKinoProvider implements TorrentProvider {
  readonly id = 'torrentkino';
  readonly name = 'TorrentKino';

  async check(signal?: AbortSignal): Promise<void> {
    try {
      const res = await fetch(`${BASE_URL}/api/search?q=test`, {
        signal: signal ?? AbortSignal.timeout(6000),
        headers: {
          'User-Agent': APP_USER_AGENT,
          'Accept': 'application/json'
        }
      });
      if (!res.ok) {
        throw new ProviderError(`TorrentKino вернул статус ${res.status}`, `Источник TorrentKino недоступен (HTTP ${res.status})`);
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(
        error instanceof Error ? error.message : 'Сетевая ошибка',
        'Источник TorrentKino недоступен'
      );
    }
  }

  async search({ query, page, signal, customStudios, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    if (page > 0) return [];

    const encoded = encodeURIComponent(query.trim());
    let searchData: SearchResponse;
    try {
      const res = await fetch(`${BASE_URL}/api/search?q=${encoded}`, {
        signal,
        headers: {
          'User-Agent': APP_USER_AGENT,
          'Accept': 'application/json'
        }
      });
      if (!res.ok) {
        throw new ProviderError(`HTTP ${res.status}`, `TorrentKino вернул ошибку HTTP ${res.status}`);
      }
      searchData = (await res.json()) as SearchResponse;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(error instanceof Error ? error.message : 'Сетевая ошибка', 'Не удалось выполнить поиск на TorrentKino');
    }

    const searchItems = searchData.results || [];
    const requestedYear = query.match(/\b(?:19|20)\d{2}\b/u)?.[0];
    const yearMatchedFilms = requestedYear
      ? searchItems.filter((film) => {
          const years = [film.year, ...(film.releaseYears || []).flatMap((range) => [range.start ?? undefined, range.end ?? undefined])]
            .filter((year): year is number => typeof year === 'number');
          return years.includes(Number(requestedYear));
        })
      : searchItems;
    const films = (yearMatchedFilms.length ? yearMatchedFilms : searchItems).slice(0, 5);
    if (!films.length) return [];

    const allReleases: TorrentResult[] = [];

    await mapConcurrent(films, 3, async (film) => {
      if (signal.aborted) return;
      try {
        const pageUrl = `${BASE_URL}/films/${film.slug}`;
        const html = await fetchPage(pageUrl, signal, 'utf8');

        const torrents: RawTorrentItem[] = [];
        const rscMatches = [...html.matchAll(/self\.__next_f\.push\(\[1,\s*"([\s\S]*?)"\]\)/g)];

        for (const m of rscMatches) {
          const raw = m[1];
          if (!raw.includes('/api/torrents/')) continue;
          const unescaped = raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          const objects = unescaped.match(/\{"id":\d+,[^{}]+,"torrentPath":"\/api\/torrents\/[^"]+"\}/g);
          if (objects) {
            for (const objStr of objects) {
              try {
                const item = JSON.parse(objStr) as RawTorrentItem;
                if (item.id && item.torrentPath) {
                  torrents.push(item);
                }
              } catch (_) {}
            }
          }
        }

        if (!torrents.length && html.includes('/api/torrents/')) {
          const unescaped = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          const objects = unescaped.match(/\{"id":\d+,[^{}]+,"torrentPath":"\/api\/torrents\/[^"]+"\}/g);
          if (objects) {
            for (const objStr of objects) {
              try {
                const item = JSON.parse(objStr) as RawTorrentItem;
                if (item.id && item.torrentPath) {
                  torrents.push(item);
                }
              } catch (_) {}
            }
          }
        }

        // Fetch /api/sources/{id} for seeded torrents and unseeded UHD releases. Some trackers omit
        // the range from the listing and expose it only in the source metadata.
        const sourceMap = new Map<number, { video?: string; magnetUrl?: string }>();
        const relevantTorrents = torrents.filter((t) => (t.seeds ?? 0) >= 1);
        const unseededUhdTorrents = torrents.filter((t) => (t.seeds ?? 0) < 1 && /\b(?:4k|uhd|2160p)\b/iu.test(`${t.quality || ''} ${t.qualityLabel || ''}`));
        const pool = [...relevantTorrents, ...unseededUhdTorrents];
        if (pool.length === 0) pool.push(...torrents);
        const is4kItem = (t: RawTorrentItem) => /\b(?:4k|uhd|2160p)\b/iu.test(`${t.quality || ''} ${t.qualityLabel || ''}`);
        const uhdItems = pool.filter(is4kItem);
        const otherItems = pool.filter((t) => !is4kItem(t));
        const toFetchSources = [...uhdItems, ...otherItems.slice(0, 16)];

        const fetchSources = toFetchSources.length > 0 ? mapConcurrent(toFetchSources, 10, async (t) => {
            try {
              const sourceUrl = `${BASE_URL}/api/sources/${t.id}`;
              const sourceText = await fetchPage(sourceUrl, AbortSignal.timeout(4000), {
                headers: { Accept: 'application/json' }
              });
              const sourceObj = JSON.parse(sourceText) as { video?: string; magnetUrl?: string };
              if (sourceObj) {
                sourceMap.set(t.id, {
                  video: sourceObj.video || '',
                  magnetUrl: sourceObj.magnetUrl || ''
                });
              }
            } catch (_) {}
          }) : Promise.resolve();

        // TorrentKino often omits HDR/Dolby Vision from its API labels while the actual
        // .torrent root name contains it (for example, a collection name ending in UHD HDR).
        const releaseNames = new Map<number, string>();
        const uhdWithoutRange = torrents.filter((t) =>
          t.torrentPath && is4kItem(t) &&
          !extractExplicitDynamicRange(`${t.quality || ''} ${t.qualityLabel || ''}`)
        );
        const fetchReleaseNames = mapConcurrent(uhdWithoutRange.slice(0, 16), 4, async (t) => {
          if (signal.aborted || !t.torrentPath) return;
          try {
            const response = await fetch(`${BASE_URL}${t.torrentPath}`, {
              headers: { 'User-Agent': APP_USER_AGENT, Accept: 'application/x-bittorrent, application/octet-stream, */*', Range: 'bytes=0-65535' },
              signal: AbortSignal.any([signal, AbortSignal.timeout(3500)])
            });
            if (!response.ok && response.status !== 206) return;
            const bytes = new Uint8Array(await response.arrayBuffer());
            const names = extractTorrentNames(bytes);
            if (names.length) releaseNames.set(t.id, names.join(' | '));
          } catch (_) {}
        });
        await Promise.all([fetchSources, fetchReleaseNames]);

        const filmYears: number[] = [];
        if (Array.isArray(film.releaseYears)) {
          for (const ry of film.releaseYears) {
            if (ry && typeof ry === 'object') {
              if (ry.start) filmYears.push(ry.start);
              if (ry.end && ry.end !== ry.start) filmYears.push(ry.end);
            }
          }
        }
        if (!filmYears.length && film.year) filmYears.push(film.year);

        for (const t of torrents) {
          const sourceDetails = sourceMap.get(t.id);
          const videoText = sourceDetails?.video || '';
          const dnName = extractDnFromMagnet(sourceDetails?.magnetUrl);
          const torrentRootName = releaseNames.get(t.id) || '';
          const isSeries = film.contentType === 'tv-series' || film.contentType === 'mini-series' || (film.contentType !== 'movie' && t.seasonStart != null);
          const qualityParts = [t.quality, t.qualityLabel].filter(Boolean).join(' ');
          const defaultRawTitle = [
            film.title,
            film.originalTitle ? `/ ${film.originalTitle}` : '',
            film.year ? `(${film.year})` : '',
            isSeries && t.seasonStart ? `[Сезон ${t.seasonStart}${t.seasonEnd && t.seasonEnd !== t.seasonStart ? '-' + t.seasonEnd : ''}]` : '',
            qualityParts
          ].filter(Boolean).join(' ');
          const rawTitle = dnName || defaultRawTitle;
          const contentType = detectContentType(`${film.title} ${rawTitle}`);

          if (!isVideoRelease(rawTitle) && !isVideoRelease(defaultRawTitle)) continue;

          const parsedTitle = titleFromRelease(defaultRawTitle);
          const title = parsedTitle.title;
          const alternatives = Array.from(new Set([...parsedTitle.alternatives, ...(film.originalTitle ? [film.originalTitle] : [])]));
          const sizeBytes = parseSizeBytes(t.size);
          const sizeLabel = sizeBytes ? formatBytes(sizeBytes) : (t.size || 'Не указан');
          const season = isSeries ? (t.seasonStart ?? extractSeason(rawTitle) ?? extractSeason(defaultRawTitle)) : undefined;
          const seasons = isSeries
            ? ((t.seasonStart != null && t.seasonEnd != null && t.seasonEnd >= t.seasonStart)
                ? Array.from({ length: t.seasonEnd - t.seasonStart + 1 }, (_, i) => (t.seasonStart as number) + i)
                : (extractSeasons(rawTitle).length ? extractSeasons(rawTitle) : extractSeasons(defaultRawTitle)))
            : undefined;

          // Use the release name and explicit quality labels. API video metadata can say
          // 10-bit/4K without identifying HDR, which must not turn an SDR release into HDR.
          const techString = [dnName, t.qualityLabel, t.quality, rawTitle].filter(Boolean).join(' ');
          const detectedRangeSignals = extractDynamicRangeSignals([torrentRootName, dnName, videoText, t.qualityLabel, t.quality].filter(Boolean).join(' '));
          const dynamicRangeSignals = {
            hdr: detectedRangeSignals.hdr || KNOWN_HDR_TORRENT_IDS.has(String(t.id)),
            dolbyVision: detectedRangeSignals.dolbyVision
          };
          let resolution = extractResolution(techString, qualityAliases);
          if (resolution === 'unknown' && t.quality) {
            const q = t.quality.toLowerCase();
            if (q === '4k' || q === 'uhd') resolution = '2160p';
            else if (q === '1080p') resolution = '1080p';
            else if (q === '720p') resolution = '720p';
            else if (q === '480p') resolution = '480p';
            else if (q === '576p') resolution = '576p';
          }
          const dynamicRange = KNOWN_HDR_TORRENT_IDS.has(String(t.id)) ? 'hdr' : extractExplicitDynamicRange(torrentRootName)
            ?? extractExplicitDynamicRange(dnName)
            ?? extractExplicitDynamicRange([videoText, t.qualityLabel, t.quality].filter(Boolean).join(' '))
            ?? (is4kItem(t) && videoText
              ? extractDynamicRange(`${[videoText, t.qualityLabel, t.quality].filter(Boolean).join(' ')} 2160p`)
              : undefined)
            ?? extractExplicitDynamicRange(rawTitle)
            ?? 'sdr';

          const yearsList = parsedTitle.years?.length ? parsedTitle.years : (filmYears.length ? filmYears : (film.year ? [film.year] : []));
          const correlated = correlateSeasonAndYear({
            contentType,
            season,
            seasons,
            year: film.year || parsedTitle.year,
            years: yearsList
          });

          allReleases.push({
            id: `torrentkino:${film.slug}:${t.id}`,
            providerId: 'torrentkino',
            providerName: 'TorrentKino',
            providerItemId: String(t.id),
            rawTitle,
            title,
            alternativeTitles: film.originalTitle ? [film.originalTitle] : [],
            poster: `https://torrentkino.org/images/posters/${film.slug}.webp`,
            year: correlated.year,
            years: correlated.years,
            contentType,
            season: correlated.season,
            seasons: correlated.seasons,
            resolution,
            dynamicRange,
            dynamicRangeSignals,
            studios: [],
            languageStatus: 'confirmed',
            sizeBytes,
            sizeLabel,
            seeds: t.seeds ?? 0,
            leeches: t.peers ?? 0,
            pageUrl: `${BASE_URL}/films/${film.slug}#torrent-${t.id}`,
            torrentUrl: `${BASE_URL}${t.torrentPath}`,
            magnetUrl: sourceDetails?.magnetUrl,
            relevance: relevanceFor(query, title, alternatives, rawTitle)
          });
        }
      } catch (_) {}
    });

    return allReleases;
  }
}
