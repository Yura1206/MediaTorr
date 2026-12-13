import type { FilterState, SortState, TorrentResult } from '../../shared/types';

const compareOptional = (left?: number | string, right?: number | string): number => {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  const a = typeof left === 'number' ? left : Date.parse(left);
  const b = typeof right === 'number' ? right : Date.parse(right);
  return a - b;
};

export const emptyFilters = (): FilterState => ({
  resolutions: [],
  dynamicRanges: [],
  seasons: [],
  studios: [],
  language: 'all',
  providers: [],
  years: [],
  contentTypes: []
});

export function filterResults(results: TorrentResult[], filters: FilterState): TorrentResult[] {
  return results.filter((item) => {
    const hdrMatches = filters.dynamicRanges.includes('hdr') && ['hdr', 'hdr10', 'hdr10plus', 'dolby-vision'].includes(item.dynamicRange);
    const contentTypeMatches = !filters.contentTypes?.length || filters.contentTypes.includes(item.contentType);
    const itemYears = item.years?.length ? item.years : (item.year !== undefined ? [item.year] : []);
    const itemSeasons = item.seasons?.length ? item.seasons : (item.season !== undefined ? [item.season] : []);

    let seasonMatches = !filters.seasons.length || filters.seasons.some((s) => itemSeasons.includes(s));
    if (filters.years?.length && (item.contentType === 'series' || item.contentType === 'reality') && itemSeasons.length > 1 && itemYears.length > 1) {
      const allowedSeasonsForYears = filters.years
        .map((y) => {
          const idx = itemYears.indexOf(y);
          return idx >= 0 && idx < itemSeasons.length ? itemSeasons[idx] : undefined;
        })
        .filter((s): s is number => s !== undefined);

      if (allowedSeasonsForYears.length > 0) {
        if (filters.seasons.length > 0) {
          seasonMatches = filters.seasons.some((s) => allowedSeasonsForYears.includes(s));
        } else {
          seasonMatches = true;
        }
      }
    }

    return (!filters.resolutions.length || filters.resolutions.includes(item.resolution))
      && (!filters.dynamicRanges.length || filters.dynamicRanges.includes(item.dynamicRange) || hdrMatches)
      && (!filters.providers?.length || filters.providers.includes(item.providerId))
      && contentTypeMatches
      && (!filters.years?.length || filters.years.some((y) => itemYears.includes(y)))
      && seasonMatches
      && (!filters.studios.length || filters.studios.some((studio) => item.studios.includes(studio)))
      && (!filters.language || filters.language === 'all' || item.languageStatus === 'confirmed');
  });
}

export function sortResults(results: TorrentResult[], sort: SortState): TorrentResult[] {
  if (sort.field === 'relevance') {
    const tiers = new Map<number, Map<string, TorrentResult[]>>();
    for (const item of results) {
      const relevance = item.relevance ?? 0;
      const providers = tiers.get(relevance) ?? new Map<string, TorrentResult[]>();
      const queue = providers.get(item.providerId) ?? [];
      queue.push(item);
      providers.set(item.providerId, queue);
      tiers.set(relevance, providers);
    }
    const ordered: TorrentResult[] = [];
    const relevances = [...tiers.keys()].sort((a, b) => (a - b) * (sort.direction === 'asc' ? 1 : -1));
    for (const relevance of relevances) {
      const queues = [...tiers.get(relevance)!.values()];
      for (const queue of queues) queue.sort((a, b) => (b.seeds ?? 0) - (a.seeds ?? 0) || (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
      let added = true;
      while (added) {
        added = false;
        for (const queue of queues) if (queue.length) { ordered.push(queue.shift()!); added = true; }
      }
    }
    return ordered;
  }
  const direction = sort.direction === 'asc' ? 1 : -1;
  return [...results].sort((left, right) => {
    let comparison = 0;
    switch (sort.field) {
      case 'title':
        comparison = left.title.localeCompare(right.title, 'ru');
        break;
      case 'seeds':
        comparison = compareOptional(left.seeds, right.seeds);
        break;
      case 'size':
        comparison = compareOptional(left.sizeBytes, right.sizeBytes);
        break;
      case 'published':
        comparison = compareOptional(left.publishedAt, right.publishedAt);
        break;
      case 'updated':
        comparison = compareOptional(left.updatedAt, right.updatedAt);
        break;
      case 'relevance':
      default: {
        comparison = left.relevance - right.relevance;
        if (comparison === 0) {
          comparison = (left.seeds ?? 0) - (right.seeds ?? 0);
        }
        if (comparison === 0 && left.publishedAt && right.publishedAt) {
          comparison = Date.parse(left.publishedAt) - Date.parse(right.publishedAt);
        }
        break;
      }
    }
    if (comparison === 0) return left.title.localeCompare(right.title, 'ru');

    // Неизвестные значения compareOptional всегда ставит в конец; направление их не переворачивает.
    const leftUnknown =
      sort.field === 'seeds' ? left.seeds === undefined :
      sort.field === 'size' ? left.sizeBytes === undefined :
      sort.field === 'published' ? left.publishedAt === undefined :
      sort.field === 'updated' ? left.updatedAt === undefined : false;

    const rightUnknown =
      sort.field === 'seeds' ? right.seeds === undefined :
      sort.field === 'size' ? right.sizeBytes === undefined :
      sort.field === 'published' ? right.publishedAt === undefined :
      sort.field === 'updated' ? right.updatedAt === undefined : false;

    if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
    return comparison * direction;
  });
}
