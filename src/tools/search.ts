import { z } from 'zod';
import { fetchWineSearch } from '../client';
import { VivinoSearchResult } from '../types';

export const searchInputSchema = {
  query: z.string().min(1)
    .describe('Search term: wine name, winery, region, grape variety, or style'),
  page: z.number().int().min(1).default(1)
    .describe(
      "Page of Vivino's results (1-based). Each page is 24 vintage listings, which " +
      'collapse to roughly 10-20 distinct wines. Keep paging while has_more is true.'
    ),
};

/** Vintage listings per page of Vivino's explore results (fixed by Vivino). */
export const VIVINO_SEARCH_PAGE_SIZE = 24;

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&rsquo;': "'",
  '&nbsp;': ' ',
};
/** Decode the handful of HTML entities that show up in winery/name text. */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&[a-z]+;/gi, (e) => HTML_ENTITIES[e] ?? e);
}

/**
 * Parse Vivino's server-rendered search HTML (/search/wines?q=… → /en/explore)
 * into wine results. Each result card is an anchor `data-testid="vintagePageLink"`
 * with `href="/<lang>/<slug>/w/<wineId>"`, a standalone
 * `wineInfoVintage__truncate--<hash>` winery div, and a
 * `wineInfoVintage__vintage--<hash>` name div. The CSS hash suffixes change per
 * Vivino build, so we match on the stable class prefixes. Vivino renders one card
 * per vintage, so the same wine_id repeats — we dedupe, keeping the first (the
 * vintage-less base card). Skips cards missing any of id / winery / name.
 */
export function parseVivinoSearchHtml(html: string): VivinoSearchResult[] {
  const results: VivinoSearchResult[] = [];
  const seen = new Set<number>();
  for (const card of html.split('data-testid="vintagePageLink"').slice(1)) {
    const idStr = card.match(/\/w\/(\d+)/)?.[1];
    const winery = card.match(/class="wineInfoVintage__truncate--\w+">([^<]+)</)?.[1];
    const name = card.match(/class="wineInfoVintage__vintage--\w+[^"]*">([^<]+)</)?.[1];
    if (!idStr || !winery || !name) continue;
    const wine_id = Number(idStr);
    if (seen.has(wine_id)) continue;
    seen.add(wine_id);
    const href = card.match(/href="(\/[a-z]{2}\/[^"]+?\/w\/\d+)/)?.[1];
    results.push({
      wine_id,
      name: decodeEntities(name).trim(),
      winery: decodeEntities(winery).trim(),
      vivino_url: href ? `https://www.vivino.com${href}` : null,
    });
  }
  return results;
}

/**
 * The total number of vintage listings matching the search, from the
 * `records_matched` field in the page's embedded (HTML-escaped) JSON. Not
 * `buyable_records_matched`. Null when the page does not carry it.
 */
export function parseRecordsMatched(html: string): number | null {
  const m = html.match(/(?:&quot;|")records_matched(?:&quot;|"):(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Whether Vivino has listings beyond `page`. Unknown total: assume a full page means more. */
export function searchHasMore(page: number, recordsMatched: number | null, cardsOnPage: number): boolean {
  if (recordsMatched === null) return cardsOnPage >= VIVINO_SEARCH_PAGE_SIZE;
  return page * VIVINO_SEARCH_PAGE_SIZE < recordsMatched;
}

export async function searchWines(args: {
  query: string;
  page: number;
}): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  try {
    const html = await fetchWineSearch(args.query, args.page);
    const results = parseVivinoSearchHtml(html);
    const recordsMatched = parseRecordsMatched(html);
    const cardsOnPage = html.split('data-testid="vintagePageLink"').length - 1;
    const result = {
      query: args.query,
      page: args.page,
      // Vintage listings across all pages, as Vivino counts them. Results are
      // deduped to distinct wines, so this is an upper bound on wines.
      total_listings: recordsMatched,
      total_pages: recordsMatched === null ? null : Math.ceil(recordsMatched / VIVINO_SEARCH_PAGE_SIZE),
      has_more: searchHasMore(args.page, recordsMatched, cardsOnPage),
      results,
    };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: 'text', text: `Error searching wines: ${message}` }] };
  }
}
