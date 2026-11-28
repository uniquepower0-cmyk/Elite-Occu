import { describe, it, expect } from 'vitest';
import {
  addIsoDays,
  getActiveProcedureTargetDate,
  evaluateOpdAutoPurge,
  rolloverProcedureFeed,
  buildEmptyOpdLivePayload,
} from './procedureRollover.js';

describe('procedureRollover & OPD 9:59 PM auto-purge', () => {
  describe('addIsoDays', () => {
    it('adds and subtracts days across month and year boundaries cleanly', () => {
      expect(addIsoDays('2026-11-30', 1)).toBe('2026-12-01');
      expect(addIsoDays('2026-12-31', 1)).toBe('2027-01-01');
      expect(addIsoDays('2026-03-01', -1)).toBe('2026-02-28');
      expect(addIsoDays('2026-11-28', -7)).toBe('2026-11-21');
      expect(addIsoDays('2026-11-28', 7)).toBe('2026-12-05');
    });
  });

  describe('evaluateOpdAutoPurge (9:59 PM Cairo)', () => {
    it('does not purge before 21:59 Cairo when current OPD is for today', () => {
      const res = evaluateOpdAutoPurge({
        cairoDateStr: '2026-11-28',
        cairoHours: 21,
        cairoMinutes: 58,
        lastOpdPurgeDate: '2026-11-27',
        currentOpdDate: '2026-11-28',
      });
      expect(res.shouldPurge).toBe(false);
      expect(res.reason).toBe('before_window');
    });

    it('triggers auto-purge at 21:59 Cairo targeting tomorrow', () => {
      const res = evaluateOpdAutoPurge({
        cairoDateStr: '2026-11-28',
        cairoHours: 21,
        cairoMinutes: 59,
        lastOpdPurgeDate: '2026-11-27',
        currentOpdDate: '2026-11-28',
      });
      expect(res.shouldPurge).toBe(true);
      expect(res.targetOpdDate).toBe('2026-11-29');
      expect(res.purgeStampDate).toBe('2026-11-28');
      expect(res.reason).toBe('scheduled_2159');
    });

    it('is strictly idempotent after purging and protects post-21:59 uploads', () => {
      const alreadyPurged = evaluateOpdAutoPurge({
        cairoDateStr: '2026-11-28',
        cairoHours: 22,
        cairoMinutes: 15,
        lastOpdPurgeDate: '2026-11-28',
        currentOpdDate: '2026-11-29',
      });
      expect(alreadyPurged.shouldPurge).toBe(false);
      expect(alreadyPurged.reason).toBe('already_purged');

      const alreadyUploadedTomorrow = evaluateOpdAutoPurge({
        cairoDateStr: '2026-11-28',
        cairoHours: 22,
        cairoMinutes: 5,
        lastOpdPurgeDate: '2026-11-27',
        currentOpdDate: '2026-11-29',
      });
      expect(alreadyUploadedTomorrow.shouldPurge).toBe(false);
      expect(alreadyUploadedTomorrow.reason).toBe('already_has_target');
    });

    it('catches up in the morning if server was idle across 21:59 and still holds yesterday OPD', () => {
      const catchup = evaluateOpdAutoPurge({
        cairoDateStr: '2026-11-29',
        cairoHours: 8,
        cairoMinutes: 0,
        lastOpdPurgeDate: '2026-11-27',
        currentOpdDate: '2026-11-28',
      });
      expect(catchup.shouldPurge).toBe(true);
      expect(catchup.targetOpdDate).toBe('2026-11-29');
      expect(catchup.purgeStampDate).toBe('2026-11-28');
      expect(catchup.reason).toBe('catchup_stale');
    });

    it('builds a clean empty Live OPD payload for the purged date', () => {
      const payload = buildEmptyOpdLivePayload('2026-11-29', '2026-11-28T19:59:00.000Z');
      expect(payload.opdDate).toBe('2026-11-29');
      expect(payload.clinics).toEqual([]);
      expect(payload.items).toEqual([]);
      expect(payload.summary.totalClinics).toBe(0);
    });
  });

  describe('getActiveProcedureTargetDate (11:59 PM Cairo rollover)', () => {
    it('stays on today at 23:58 and advances to tomorrow at 23:59', () => {
      expect(getActiveProcedureTargetDate({ dateStr: '2026-11-28', hours: 23, minutes: 58 })).toBe('2026-11-28');
      expect(getActiveProcedureTargetDate({ dateStr: '2026-11-28', hours: 23, minutes: 59 })).toBe('2026-11-29');
      expect(getActiveProcedureTargetDate({ dateStr: '2026-11-29', hours: 0, minutes: 0 })).toBe('2026-11-29');
    });
  });

  describe('rolloverProcedureFeed (14-day window & auto-promotion)', () => {
    it('auto-promotes tomorrow cases into Today, moves yesterday into Recent, and prunes items older than -7d', () => {
      const initialFeed = {
        unit: 'endoscopy',
        referenceDate: '2026-11-28',
        windowStart: '2026-11-21',
        windowEnd: '2026-12-05',
        updatedAt: '2026-11-28T14:00:00.000Z',
        items: [
          { id: 'too-old', procedureDate: '2026-11-21', status: 'Completed' }, // becomes -8d on Nov 29 -> PRUNED
          { id: 'past-edge', procedureDate: '2026-11-22', status: 'Completed' }, // -7d on Nov 29 -> KEPT
          { id: 'yesterday', procedureDate: '2026-11-28', status: 'Completed' }, // -1d on Nov 29 -> RECENT
          { id: 'promoted-1', procedureDate: '2026-11-29', status: 'Scheduled' }, // -> PROMOTED TO TODAY
          { id: 'promoted-2', procedureDate: '2026-11-29', status: 'InOR' }, // -> PROMOTED TO TODAY (InProgress)
          { id: 'future-1', procedureDate: '2026-12-05', status: 'Scheduled' }, // +6d -> UPCOMING
        ],
      };

      const { changed, payload } = rolloverProcedureFeed(initialFeed, '2026-11-29', '2026-11-28T21:59:00.000Z');
      expect(changed).toBe(true);
      expect(payload).not.toBeNull();
      expect(payload!.referenceDate).toBe('2026-11-29');
      expect(payload!.windowStart).toBe('2026-11-22');
      expect(payload!.windowEnd).toBe('2026-12-06');
      expect(payload!.items!.map((i) => i.id)).toEqual([
        'past-edge',
        'yesterday',
        'promoted-1',
        'promoted-2',
        'future-1',
      ]);
      expect(payload!.summary).toEqual({
        totalCount: 5,
        todayCount: 2,
        upcomingCount: 1,
        recentCount: 2,
        inProgressCount: 1,
        completedTodayCount: 0,
        scheduledTodayCount: 1,
      });
      // Original Power BI updatedAt is preserved; rolledOverBy marks app promotion
      expect(payload!.updatedAt).toBe('2026-11-28T14:00:00.000Z');
      expect(payload!.rolledOverBy).toBe('app');

      // Re-running on the same date is a clean no-op
      const second = rolloverProcedureFeed(payload!, '2026-11-29');
      expect(second.changed).toBe(false);
    });
  });
});
