import * as cheerio from 'cheerio';
import type { RuTrackerAuth, TorrentResult } from '../../shared/types';
import {
  correlateSeasonAndYear,
  detectContentType, extractDynamicRange, extractDynamicRangeSignals, extractExplicitDynamicRange, extractResolution, extractSeason, extractSeasons, extractStudios,
  formatBytes, isVideoRelease, parseRussianDate, parseSizeBytes, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { APP_USER_AGENT, encodeWin1251, type Fetcher, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

const BASE_URL = 'https://rutracker.org';

/** RuTracker puts codec details inside the post body, sometimes split across
 * nested spans/line breaks. Extract it from the whole post body instead of
 * relying on one exact table-cell selector. */
export function extractRutrackerVideoBlock(topicHtml: string): string {
  const $ = cheerio.load(topicHtml);
  const bodies = $('td.post_body, div.post_body').toArray();
  for (const body of bodies) {
    const bodyElement = $(body);
    for (const label of bodyElement.find('.post-b').toArray()) {
      if ($(label).text().trim().replace(/:$/u, '').trim().toLocaleLowerCase('ru-RU') !== 'видео') continue;

      // On RuTracker, the label and value are separate siblings and the field
      // ends at <hr>. Element.text() joins "BDMV" + "Видео" without a space,
      // so parsing flattened text can miss the label boundary entirely.
      const value: string[] = [];
      let sibling = label.next;
      while (sibling) {
        if (sibling.type === 'tag') {
          const classes = sibling.attribs?.class?.split(/\s+/u) ?? [];
          if (sibling.name === 'hr' || classes.includes('post-b')) break;
          value.push($(sibling).text());
        } else if (sibling.type === 'text') {
          value.push(sibling.data);
        }
        sibling = sibling.next;
      }
      const result = value.join(' ').replace(/^\s*:\s*/u, '').replace(/[\s\u00a0]+/gu, ' ').trim();
      if (result) return result;
    }
  }

  // Fallback for older topic markup without the current .post-b labels.
  const flattened = $.root().text().replace(/[\s\u00a0]+/gu, ' ').trim();
  const fallback = flattened.match(/Видео\s*:\s*([\s\S]*?)(?=\s*(?:Аудио(?:\s+\d+)?|Субтитры?|Скриншоты?)\s*:|$)/iu)?.[1]?.trim();
  if (fallback) return fallback;
  return '';
}

export class RutrackerProvider implements TorrentProvider {
  readonly id = 'rutracker';
  readonly name = 'RuTracker';

  constructor(
    private readonly getAuth: () => RuTrackerAuth | undefined,
    private readonly customFetch?: () => Fetcher,
    private readonly pageLoader?: (url: string, signal?: AbortSignal) => Promise<string>
  ) {}

  async search({ query, page, signal, customStudios, qualityAliases, rutrackerAuth }: ProviderSearchOptions): Promise<TorrentResult[]> {
    const auth = rutrackerAuth ?? this.getAuth();
    if (!auth?.authorized) {
      throw new ProviderError(
        'RuTracker requires authorization',
        'RuTracker требует авторизации. Откройте настройки и выполните вход в аккаунт.'
      );
    }

    const encoded = encodeWin1251(query);
    const url = `${BASE_URL}/forum/tracker.php?nm=${encoded}&o=10&s=2&start=${page * 50}`;

    let html: string;
    if (this.pageLoader) {
      html = await this.pageLoader(url, signal);
    } else {
      const headers: Record<string, string> = {};
      if (auth.cookie) {
        headers.Cookie = auth.cookie;
      }
      const fetcher = this.customFetch?.() ?? fetch;
      html = await fetchPage(url, signal, 'win1251', headers, fetcher);
    }

    if (html.includes('Just a moment...') || html.includes('Один момент…') || html.includes('challenge-running')) {
      throw new ProviderError(
        'RuTracker Cloudflare verification required',
        'RuTracker требует подтверждения Cloudflare («Один момент...»). Откройте настройки и выполните повторный вход.'
      );
    }

    if ((html.includes('login.php') || html.includes('login_username')) && !html.includes('tor-tbl')) {
      throw new ProviderError(
        'RuTracker session expired',
        'Сессия RuTracker не авторизована или устарела. Пожалуйста, выполните повторный вход в настройках.'
      );
    }

    const $ = cheerio.load(html);
    const results: TorrentResult[] = [];

    $('#tor-tbl tbody tr.tCenter, .forumline tbody tr.tCenter').each((_, element) => {
      const row = $(element);
      const titleLink = row.find('a.tt-text, a.genmed b a, a[href*="viewtopic.php?t="]').first();
      const rawTitle = titleLink.text().trim();
      const href = titleLink.attr('href');
      if (!rawTitle || !href) return;

      const forumName = row.find('td.f-name a, td.f-name').text().trim();
      if (!isVideoRelease(rawTitle, forumName)) return;

      const topicId = href.match(/[?&]t=(\d+)/u)?.[1] || titleLink.attr('data-topic_id');
      const pageUrl = new URL(href, `${BASE_URL}/forum/`).toString();
      const torrentUrl = topicId ? `${BASE_URL}/forum/dl.php?t=${topicId}` : undefined;

      // Size
      const sizeCell = row.find('td.tor-size');
      const sizeBytesAttr = Number(sizeCell.attr('data-ts_text'));
      const sizeText = sizeCell.text().replace(/\s+/g, ' ').trim();
      const sizeBytes = Number.isFinite(sizeBytesAttr) && sizeBytesAttr > 0 ? sizeBytesAttr : parseSizeBytes(sizeText);

      // Seeders & Leechers
      const seedText = row.find('td.seedmed b, .seedmed b, .seedmed').first().text();
      const leechText = row.find('td.leechmed, .leechmed').first().text();
      const seeds = positiveNumber(seedText);
      const leeches = positiveNumber(leechText);

      // Date
      const dateCell = row.find('td[data-ts_text]').last();
      const timestamp = Number(dateCell.attr('data-ts_text'));
      const publishedAt = Number.isFinite(timestamp) && timestamp > 0
        ? new Date(timestamp * 1000).toISOString()
        : parseRussianDate(dateCell.text().trim());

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
        id: `${this.id}:${topicId ?? href}`,
        providerId: this.id,
        providerName: this.name,
        providerItemId: topicId,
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

    // Search titles do not always carry the range tag. RuTracker's topic post has
    // an authoritative technical "Видео:" line; inspect UHD entries that lack an
    // explicit range in their title before showing the search results.
    const uhdMissingRange = results.filter((item) =>
      item.torrentUrl &&
      /(?:2160p|\b4k\b|\buhd\b)/iu.test(item.rawTitle) &&
      (item.dynamicRange === 'sdr' || item.dynamicRange === 'unknown')
    );
    await mapConcurrent(uhdMissingRange.slice(0, 12), 4, async (item) => {
      if (signal.aborted || !item.torrentUrl) return;
      try {
        // Topic metadata may identify HDR in the technical "Видео" field even when
        // neither the release title nor the .torrent root name contains the tag.
        // The gateway cascade can take up to ~28 seconds (Worker then Supabase).
        // A 5-second outer timeout aborted the fallback before it could respond,
        // silently leaving these releases classified as SDR.
        const topicSignal = AbortSignal.any([signal, AbortSignal.timeout(32_000)]);
        const topicHtml = this.pageLoader
          ? await this.pageLoader(item.pageUrl, topicSignal)
          : await fetchPage(item.pageUrl, topicSignal, 'win1251', {
              Cookie: auth.cookie || '',
              'User-Agent': auth.userAgent || APP_USER_AGENT
            });
        const videoBlock = extractRutrackerVideoBlock(topicHtml);
        const topicRange = extractExplicitDynamicRange(videoBlock);
        if (topicRange) {
          item.dynamicRange = topicRange;
          const signals = extractDynamicRangeSignals(videoBlock);
          item.dynamicRangeSignals = { hdr: signals.hdr, dolbyVision: signals.dolbyVision };
        }

        if (!videoBlock) {
          console.warn(`[RuTracker metadata] Topic ${item.providerItemId ?? item.id}: no “Видео:” field found in ${topicHtml.length} chars of topic HTML.`);
        }
      } catch (error) {
        // Metadata enrichment is optional; retain the result but make failures
        // diagnosable without logging cookies, credentials, or page contents.
        console.warn(`[RuTracker metadata] Topic ${item.providerItemId ?? item.id}: topic metadata fetch/parse failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(30_000)): Promise<void> {
    const auth = this.getAuth();
    if (!auth?.authorized) {
      throw new ProviderError(
        'RuTracker not authorized',
        'Требуется авторизация (нажмите «Авторизация» в настройках)'
      );
    }
    let html: string;
    const testUrl = `${BASE_URL}/forum/tracker.php`;
    if (this.pageLoader) {
      html = await this.pageLoader(testUrl, signal);
    } else {
      const headers: Record<string, string> = {};
      if (auth.cookie) headers.Cookie = auth.cookie;
      const fetcher = this.customFetch?.() ?? fetch;
      html = await fetchPage(testUrl, signal, 'win1251', headers, fetcher);
    }
    if (html.includes('Just a moment...') || html.includes('Один момент…') || html.includes('challenge-running')) {
      throw new ProviderError(
        'RuTracker Cloudflare verification required',
        'RuTracker требует подтверждения Cloudflare («Один момент...»). Выполните повторный вход в настройках.'
      );
    }
    if ((html.includes('login_username') || html.includes('login.php')) && !html.includes('tor-tbl')) {
      throw new ProviderError(
        'RuTracker session invalid',
        'Сессия RuTracker недействительна или устарела. Пожалуйста, выполните повторный вход в настройках.'
      );
    }
  }
}

function positiveNumber(value: string): number | undefined {
  const result = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(result) && result >= 0 ? result : undefined;
}
