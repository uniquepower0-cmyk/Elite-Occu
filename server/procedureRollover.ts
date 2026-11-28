export interface ProcedureFeedSummary {
  totalCount: number;
  todayCount: number;
  upcomingCount: number;
  recentCount: number;
  inProgressCount: number;
  completedTodayCount: number;
  scheduledTodayCount?: number;
}

export interface ProcedureFeedItem {
  procedureDate?: string;
  status?: string;
  [key: string]: any;
}

export interface ProcedureFeedPayload {
  unit?: 'cathlab' | 'endoscopy' | string;
  referenceDate?: string;
  windowStart?: string;
  windowEnd?: string;
  updatedAt?: string;
  source?: string;
  lastRolloverDate?: string;
  rolledOverBy?: string;
  rolledOverAt?: string;
  summary?: Partial<ProcedureFeedSummary>;
  items?: ProcedureFeedItem[];
  [key: string]: any;
}

export interface OpdAutoPurgeDecision {
  shouldPurge: boolean;
  targetOpdDate: string;
  purgeStampDate: string;
  reason: 'scheduled_2159' | 'catchup_stale' | 'already_purged' | 'already_has_target' | 'before_window';
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Adds (or subtracts) calendar days on a YYYY-MM-DD date string using pure UTC date math.
 */
export function addIsoDays(isoDate: string, deltaDays: number): string {
  if (!ISO_DATE_RE.test(String(isoDate || '').trim())) {
    return isoDate;
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns the active Cairo reference date for Endoscopy & Cath Lab schedules.
 * At 11:59 PM (23:59) Cairo time, advances immediately to the next calendar day
 * so tomorrow's pre-loaded procedures auto-promote into "Today".
 */
export function getActiveProcedureTargetDate(cairoNow: {
  dateStr: string;
  hours: number;
  minutes: number;
}): string {
  if (cairoNow.hours === 23 && cairoNow.minutes >= 59) {
    return addIsoDays(cairoNow.dateStr, 1);
  }
  return cairoNow.dateStr;
}

/**
 * Evaluates whether OPD schedules (state/opd_list & feeds/opd_live) should auto-purge
 * at 9:59 PM (21:59) Cairo time or catch up if a previous day's schedule remained stale.
 * Strictly idempotent: once purged for a day, any sheet uploaded after 21:59 PM is preserved.
 */
export function evaluateOpdAutoPurge(params: {
  cairoDateStr: string;
  cairoHours: number;
  cairoMinutes: number;
  lastOpdPurgeDate?: string | null;
  currentOpdDate?: string | null;
}): OpdAutoPurgeDecision {
  const { cairoDateStr, cairoHours, cairoMinutes } = params;
  const lastPurge = String(params.lastOpdPurgeDate || '').trim();
  const currentOpd = String(params.currentOpdDate || '').trim();
  const tomorrowDate = addIsoDays(cairoDateStr, 1);
  const yesterdayDate = addIsoDays(cairoDateStr, -1);

  const isAtOrAfter2159 = cairoHours > 21 || (cairoHours === 21 && cairoMinutes >= 59);

  if (isAtOrAfter2159) {
    if (lastPurge === cairoDateStr) {
      return {
        shouldPurge: false,
        targetOpdDate: tomorrowDate,
        purgeStampDate: cairoDateStr,
        reason: 'already_purged',
      };
    }
    if (ISO_DATE_RE.test(currentOpd) && currentOpd >= tomorrowDate) {
      return {
        shouldPurge: false,
        targetOpdDate: tomorrowDate,
        purgeStampDate: cairoDateStr,
        reason: 'already_has_target',
      };
    }
    return {
      shouldPurge: true,
      targetOpdDate: tomorrowDate,
      purgeStampDate: cairoDateStr,
      reason: 'scheduled_2159',
    };
  }

  // Catch-up guard: if the server was idle across 21:59 yesterday and still holds an older OPD list
  if (
    ISO_DATE_RE.test(currentOpd) &&
    currentOpd < cairoDateStr &&
    lastPurge !== yesterdayDate &&
    lastPurge !== cairoDateStr
  ) {
    return {
      shouldPurge: true,
      targetOpdDate: cairoDateStr,
      purgeStampDate: yesterdayDate,
      reason: 'catchup_stale',
    };
  }

  return {
    shouldPurge: false,
    targetOpdDate: cairoDateStr,
    purgeStampDate: lastPurge || '',
    reason: 'before_window',
  };
}

/**
 * Recomputes procedure feed summary counters relative to targetRefDate.
 */
export function computeProcedureSummary(
  items: ProcedureFeedItem[],
  targetRefDate: string,
): ProcedureFeedSummary {
  let todayCount = 0;
  let upcomingCount = 0;
  let recentCount = 0;
  let inProgressCount = 0;
  let completedTodayCount = 0;
  let scheduledTodayCount = 0;

  for (const item of items) {
    const d = String(item?.procedureDate || '').trim();
    if (!d) continue;
    const statusLower = String(item?.status || '').trim().toLowerCase();
    if (d === targetRefDate) {
      todayCount++;
      if (statusLower === 'inor' || statusLower === 'in progress' || statusLower === 'in_progress') {
        inProgressCount++;
      } else if (statusLower === 'completed' || statusLower === 'done') {
        completedTodayCount++;
      } else {
        scheduledTodayCount++;
      }
    } else if (d > targetRefDate) {
      upcomingCount++;
    } else {
      recentCount++;
    }
  }

  return {
    totalCount: items.length,
    todayCount,
    upcomingCount,
    recentCount,
    inProgressCount,
    completedTodayCount,
    scheduledTodayCount,
  };
}

/**
 * Rolls over an Endoscopy or Cath Lab feed payload to `targetRefDate`:
 * - Advances `referenceDate` to `targetRefDate` (auto-promoting pre-loaded future-day cases to Today)
 * - Slides the rolling 14-day window (`targetRefDate - 7d .. targetRefDate + 7d`)
 * - Prunes items strictly outside `[windowStart, windowEnd]`
 * - Recomputes `summary` counts relative to `targetRefDate`
 *
 * Pure & idempotent: returns `changed: false` when already rolled over and clean.
 */
export function rolloverProcedureFeed(
  payload: ProcedureFeedPayload | null | undefined,
  targetRefDate: string,
  nowIso: string = new Date().toISOString(),
): { changed: boolean; payload: ProcedureFeedPayload | null } {
  if (!payload || typeof payload !== 'object') {
    return { changed: false, payload: null };
  }
  if (!ISO_DATE_RE.test(String(targetRefDate || '').trim())) {
    return { changed: false, payload };
  }

  const windowStart = addIsoDays(targetRefDate, -7);
  const windowEnd = addIsoDays(targetRefDate, 7);
  const currentRef = String(payload.referenceDate || '').trim();
  const items = Array.isArray(payload.items) ? payload.items : [];

  const needsAdvance = !ISO_DATE_RE.test(currentRef) || currentRef < targetRefDate;
  const effectiveRef = needsAdvance ? targetRefDate : currentRef;
  const effectiveStart = addIsoDays(effectiveRef, -7);
  const effectiveEnd = addIsoDays(effectiveRef, 7);

  const keptItems = items.filter((item) => {
    const d = String(item?.procedureDate || '').trim();
    if (!ISO_DATE_RE.test(d)) return true;
    return d >= effectiveStart && d <= effectiveEnd;
  });

  const prunedAny = keptItems.length !== items.length;
  const needsWindowUpdate =
    payload.windowStart !== effectiveStart || payload.windowEnd !== effectiveEnd;

  const nextSummary = computeProcedureSummary(keptItems, effectiveRef);
  const prevSummary = payload.summary || {};
  const summaryChanged =
    prevSummary.totalCount !== nextSummary.totalCount ||
    prevSummary.todayCount !== nextSummary.todayCount ||
    prevSummary.upcomingCount !== nextSummary.upcomingCount ||
    prevSummary.recentCount !== nextSummary.recentCount ||
    prevSummary.inProgressCount !== nextSummary.inProgressCount ||
    prevSummary.completedTodayCount !== nextSummary.completedTodayCount;

  if (!needsAdvance && !prunedAny && !needsWindowUpdate && !summaryChanged) {
    return { changed: false, payload };
  }

  return {
    changed: true,
    payload: {
      ...payload,
      referenceDate: effectiveRef,
      windowStart: effectiveStart,
      windowEnd: effectiveEnd,
      summary: nextSummary,
      items: keptItems,
      lastRolloverDate: effectiveRef,
      rolledOverBy: 'app',
      rolledOverAt: nowIso,
    },
  };
}

/**
 * Builds an empty Live OPD feed payload for a freshly purged day.
 */
export function buildEmptyOpdLivePayload(targetOpdDate: string, nowIso: string = new Date().toISOString()) {
  return {
    date: targetOpdDate,
    opdDate: targetOpdDate,
    purgedForDate: targetOpdDate,
    purgedBy: 'app_auto_purge',
    updatedAt: nowIso,
    summary: {
      totalClinics: 0,
      totalRegistered: 0,
      totalSeen: 0,
      totalWaiting: 0,
      totalBooked: 0,
    },
    clinics: [],
    items: [],
  };
}
