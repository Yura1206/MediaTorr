import * as cheerio from 'cheerio';
import type { TorrentResult } from '../../shared/types';
import {
  cleanAndDeduplicateVoices,
  correlateSeasonAndYear,
  detectContentType, extractDynamicRange, extractResolution, extractSeason, extractSeasons, extractStudios,
  formatBytes, isVideoRelease, parseRussianDate, parseSizeBytes, parseTopicHtml, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

const BASE_URLS = ['https://rutor.info', 'https://rutor.is'];

export class RutorProvider implements TorrentProvider {
  readonly id = 'rutor';
  readonly name = 'RuTor';

  async search({ query, page, signal, customStudios, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    let html: string | undefined;
    let baseUrl = BASE_URLS[0];
    let lastError: unknown;
    for (const candidate of BASE_URLS) {
      try {
        html = await fetchPage(`${candidate}/search/${page}/0/300/0/${encodeURIComponent(query)}`, signal);
        baseUrl = candidate;
        break;
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
    }
    if (!html) throw lastError instanceof ProviderError ? lastError : new ProviderError('No RuTor endpoint available', 'RuTor временно недоступен');
    const $ = cheerio.load(html);
    const results: TorrentResult[] = [];
    $('table').eq(2).find('tbody tr').each((_, element) => {
      const row = $(element);
      const releaseLink = row.find('a[href^="/torrent/"]').first();
      const href = releaseLink.attr('href');
      const rawTitle = releaseLink.text().trim();
      if (!href || !rawTitle) return;
      if (row.find('a[href^="/audio"], a[href^="/games"], a[href^="/soft"], a[href^="/books"]').length > 0) return;
      if (!isVideoRelease(rawTitle)) return;
      const cells = row.find('td');
      const sizeIndex = cells.length === 5 ? 3 : cells.length === 4 ? 2 : -1;
      const sizeLabel = sizeIndex >= 0 ? cells.eq(sizeIndex).text().replace(/\s+/g, ' ').trim() : 'Не указано';
      const pageUrl = new URL(href, baseUrl).toString();
      const itemId = href.match(/\/torrent\/(\d+)/u)?.[1];
      const magnet = row.find('a[href^="magnet:"]').first().attr('href');
      const downloadHref = row.find('a.downgif, a[href*="/download/"]').first().attr('href');
      const torrentUrl = downloadHref ? new URL(downloadHref, baseUrl).toString() : undefined;
      const { title, alternatives, year, years } = titleFromRelease(rawTitle);
      const studios = extractStudios(rawTitle, customStudios);
      const seeds = numberOrUndefined(row.find('.green').first().text());
      const leeches = numberOrUndefined(row.find('.red').first().text());
      const publishedAt = parseRussianDate(cells.eq(0).text().replace(/\s+/g, ' ').trim());
      const contentType = detectContentType(rawTitle);
      const correlated = correlateSeasonAndYear({
        contentType,
        season: extractSeason(rawTitle),
        seasons: extractSeasons(rawTitle),
        year,
        years
      });

      results.push({
        id: `${this.id}:${itemId ?? pageUrl}`,
        providerId: this.id,
        providerName: this.name,
        providerItemId: itemId,
        rawTitle,
        title,
        alternativeTitles: alternatives,
        year: correlated.year,
        years: correlated.years,
        contentType,
        season: correlated.season,
        seasons: correlated.seasons,
        resolution: extractResolution(rawTitle, qualityAliases),
        dynamicRange: extractDynamicRange(rawTitle),
        studios,
        languageStatus: russianLanguageStatus(rawTitle, studios),
        sizeBytes: parseSizeBytes(sizeLabel),
        sizeLabel: parseSizeBytes(sizeLabel) ? formatBytes(parseSizeBytes(sizeLabel)) : 'Не указано',
        seeds,
        leeches,
        publishedAt,
        pageUrl,
        torrentUrl,
        magnetUrl: validMagnet(magnet) ? magnet : undefined,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    const needsTopicCheck = results.filter((item) => item.pageUrl && (item.resolution === 'unknown' || item.resolution === '2160p'));
    await mapConcurrent(needsTopicCheck, 6, async (item) => {
      if (signal.aborted) return;
      try {
        const topicHtml = await fetchPage(item.pageUrl, AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
        const details = parseTopicHtml(topicHtml);
        if (details.resolution && details.resolution !== 'unknown') item.resolution = details.resolution;
        if (details.dynamicRange && details.dynamicRange !== 'unknown') item.dynamicRange = details.dynamicRange;
        if (details.magnetUrl && !item.magnetUrl) item.magnetUrl = details.magnetUrl;
      } catch { /* Keep parsed search values when a topic page is unreachable. */ }
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(6_000)): Promise<void> {
    let lastError: unknown;
    for (const candidate of BASE_URLS) {
      try {
        const candidateSignal = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
        await fetchPage(`${candidate}/search/`, candidateSignal);
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError ?? new ProviderError('RuTor unreachable', 'Источник RuTor недоступен');
  }
}

function numberOrUndefined(value: string): number | undefined {
  const number = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function validMagnet(value?: string): value is string {
  return Boolean(value && /^magnet:\?xt=urn:btih:[a-z0-9]{32,64}/iu.test(value));
}
