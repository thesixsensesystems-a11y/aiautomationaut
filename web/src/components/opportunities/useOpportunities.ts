import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { Filters, RankedEntity } from './types';

/** Enough for the pilot's data; the list says when more rows match. */
export const MAX_ROWS = 2000;
const PAGE = 1000; // the API's max_rows

const COLUMNS = 'id, external_ref, name, address, municipality, region_id, region_code, region_name, '
  + 'lat, lng, subunit_count, score, is_opportunity, score_breakdown, rank_overall, rank_in_region';

// Characters with a meaning in a PostgREST ilike filter
const escapeLike = (s: string) => s.replace(/[\\%_,()]/g, (c) => `\\${c}`);

/** externalKey: bump it to reload, e.g. after a rescore. */
export function useOpportunities(filters: Filters, externalKey = 0) {
  const [rows, setRows] = useState<RankedEntity[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // the API returns at most PAGE rows per request, so larger lists come in pages
    const page = (from: number) => {
      let query = supabase.from('opportunity_ranking').select(COLUMNS, { count: 'exact' })
        .not('lat', 'is', null)
        .order('rank_overall').order('name').order('id')
        .range(from, Math.min(from + PAGE, MAX_ROWS) - 1);
      if (filters.regionId) query = query.eq('region_id', filters.regionId);
      if (filters.minScore > 0) query = query.gte('score', filters.minScore);
      if (filters.onlyOpportunities) query = query.eq('is_opportunity', true);
      const search = filters.search.trim();
      if (search) query = query.ilike('name', `%${escapeLike(search)}%`);
      return query;
    };

    (async () => {
      const all: RankedEntity[] = [];
      let count = 0;
      for (let from = 0; from < MAX_ROWS; from += PAGE) {
        const { data, count: c, error } = await page(from);
        if (cancelled) return;
        if (error) {
          setError(`Could not load the opportunities: ${error.message}`);
          setRows([]);
          return;
        }
        count = c ?? 0;
        all.push(...(data as unknown as RankedEntity[]));
        if (!data?.length || all.length >= count) break;
      }
      setError(null);
      setRows(all);
      setTotal(count);
    })();
    return () => { cancelled = true; };
  }, [filters.regionId, filters.minScore, filters.onlyOpportunities, filters.search, reloadKey, externalKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  return { rows, total, error, reload };
}
