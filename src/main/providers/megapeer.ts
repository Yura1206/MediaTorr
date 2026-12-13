import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { TorrentResult } from '../../shared/types';
import {
  cleanAndDeduplicateVoices,
  correlateSeasonAndYear,
  detectContentType, extractDynamicRange, extractResolution, extractSeason, extractSeasons, extractStudios,
  formatBytes, isVideoRelease, parseRussianDate, parseSizeBytes, parseTopicHtml, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { encodeWin1251, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

const BASE_URL = 'https://megapeer.vip';

export class MegapeerProvider implements TorrentProvider {
  readonly id = 'megapeer';
  readonly name = 'MegaPeer';

  async search({ query, page, signal, customStudios, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    const encoded = encodeWin1251(query);
    const url = `${BASE_URL}/browse.php?search=${encoded}&page=${page}`;
    let html: string;
    try {
      html = await fetchPage(url, signal, 'win1251');
    } catch (err) {
      if (err instanceof ProviderError && (err.message.includes('404') || err.userMessage?.includes('404'))) {
        return [];
      }
      throw err;
    }
    const $ = cheerio.load(html);
    const results: TorrentResult[] = [];

    $('tr').has('a[href*="/torrent/"]').each((_, element) => {
      const row = $(element);
      const titleLink = row.find('a.url, a[href*="/torrent/"]').first();
      const rawTitle = titleLink.text().trim();
      const href = titleLink.attr('href');
      if (!rawTitle || !href) return;
      if (!isVideoRelease(rawTitle)) return;

      const itemId = href.match(/\/torrent\/(\d+)/u)?.[1];
      const downloadHref = row.find('a[href*="/download/"]').first().attr('href');
      const torrentUrl = downloadHref ? new URL(downloadHref, BASE_URL).toString() : undefined;
      const pageUrl = new URL(href, BASE_URL).toString();

      const cells = row.find('td');
      const dateText = cells.eq(0).text().replace(/\s+/g, ' ').trim();
      const publishedAt = parseRussianDate(dateText);

      // Size is usually in td with align="right" or index 2
      const sizeText = row.find('td[align="right"]').first().text().trim() || cells.eq(2).text().trim();
      const sizeBytes = parseSizeBytes(sizeText);

      // Seeders / leechers
      const seedText = counterText(row, 'seed');
      const leechText = counterText(row, 'leech');
      const seeds = positiveNumber(seedText);
      const leeches = positiveNumber(leechText);

      const { title, alternatives, year, years } = titleFromRelease(rawTitle);
      const studios = extractStudios(rawTitle, customStudios);
      const contentType = detectContentType(rawTitle);
      const correlated = correlateSeasonAndYear({
        contentType,
        season: extractSeason(rawTitle),
        seasons: extractSeasons(rawTitle),
        year,
        years
      });

      results.push({
        id: `${this.id}:${itemId ?? href}`,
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
        sizeBytes,
        sizeLabel: sizeBytes ? formatBytes(sizeBytes) : sizeText || 'Не указано',
        seeds,
        leeches,
        publishedAt,
        pageUrl,
        torrentUrl,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(6_000)): Promise<void> {
    await fetchPage(`${BASE_URL}/browse.php?search=test`, signal, 'win1251');
  }
}

function counterText(row: cheerio.Cheerio<AnyNode>, kind: 'seed' | 'leech'): string {
  const icon = row.find(`img[src*="${kind}"]`).first();
  const cell = icon.closest('td');
  const font = cell.find('font');
  const value = kind === 'seed' ? font.first().text() : font.last().text();
  return value.trim() || icon.parent().text().trim();
}

function positiveNumber(value: string): number | undefined {
  const result = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(result) && result >= 0 ? result : undefined;
}
