import { describe, it, expect, vi } from 'vitest';
import {
  buildVipDischargeKey,
  buildVipErEventDedupKey,
  formatVipDischargeMessage,
  formatVipAdmissionMessage,
  formatVipErAdmissionMessage,
  formatVipErDischargeMessage,
  normalizeContractorForVipAlert,
  notifyPowerBiVipDischarges,
  notifyPowerBiVipAdmissions,
  notifyHmisVipErAdmissions,
  notifyHmisVipErDischarges,
  signVipSyncEventPayload,
  verifyVipSyncEventRequest,
  shouldNodeRunBackgroundVipAutomation,
  resolveDeploymentNodeLabel,
  isPrimaryNodeHealthy,
  resetPrimaryHealthCacheForTests,
  pruneRollingDedupMap,
  getActiveDedupKeys,
  ROLLING_VIP_DEDUP_TTL_MS,
} from './vipDischargeNotifier.js';

describe('vipDischargeNotifier', () => {
  it('formats Option 1 + Contractor WhatsApp message', () => {
    const msg = formatVipDischargeMessage({
      patientName: 'سهير ابراهيم مصطفى صيام',
      roomNumber: '405 A',
      contractor: '001 - شركة Allianz',
      cairoTime: '2026-11-21 15:30',
    });

    expect(msg).toBe(
      [
        '👑 *VIP Patient Discharged*',
        '━━━━━━━━━━━━━━━━━━━━',
        '• *Name:* سهير ابراهيم مصطفى صيام',
        '• *Room:* 405 A',
        '• *Contractor:* Allianz',
        '• *Status:* Discharged ✅',
        '• *Time:* 2026-11-21 15:30',
        '━━━━━━━━━━━━━━━━━━━━',
        '_Elite Hospital Occupancy Manager_',
      ].join('\n')
    );
  });

  it('falls back to Cash / Self-Pay when contractor is blank or numeric noise', () => {
    expect(normalizeContractorForVipAlert('')).toBe('Cash / Self-Pay');
    expect(normalizeContractorForVipAlert('-')).toBe('Cash / Self-Pay');
    expect(normalizeContractorForVipAlert('12.5')).toBe('Cash / Self-Pay');
    expect(normalizeContractorForVipAlert('001 - main')).toBe('Cash / Self-Pay');
  });

  it('builds canonical dedup key from MRN digits or normalized name', () => {
    expect(buildVipDischargeKey({ mrn: 'MRN-001234', name: 'Test' })).toBe('mrn:001234');
    expect(buildVipDischargeKey({ mrn: '', name: '  أحمد   محمد  ' })).toBe('name:أحمد محمد');
  });

  it('sends alert once for auto-discharged VIP and skips companions, manual discharges, room 323, and duplicates', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = (name: string) => name.includes('سهير') || name.includes('محمد عيد');

    const res1 = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', contractor: '002 - AXA', dischargeType: 'auto' },
        { name: 'مرافق سهير', room: '405 C', mrn: '1002', contractor: 'AXA', dischargeType: 'auto' },
        { name: 'محمد عيد نجا نجا', room: '409', mrn: '1003', contractor: 'Bupa', dischargeType: 'manual' },
        { name: 'مريض غسيل', room: '323', mrn: '1004', contractor: 'Cash', dischargeType: 'auto' },
        { name: 'غير في اي بي', room: '410', mrn: '1005', contractor: 'Cash', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      targetGroups: ['1203630@g.us'],
      sendFn,
      cairoTime: '2026-11-21 15:30',
    });

    expect(sendFn).toHaveBeenCalledTimes(1);
    expect(sendFn.mock.calls[0][0]).toContain('سهير ابراهيم مصطفى صيام');
    expect(sendFn.mock.calls[0][0]).toContain('• *Contractor:* AXA');
    expect(res1.sentCount).toBe(1);
    expect(res1.notifiedKeys).toEqual(['mrn:1001']);

    // Second run with same discharge must be deduplicated
    const res2 = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', contractor: '002 - AXA', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: res1.notifiedKeys,
      paused: false,
      targetGroups: ['1203630@g.us'],
      sendFn,
      cairoTime: '2026-11-21 15:35',
    });

    expect(sendFn).toHaveBeenCalledTimes(1);
    expect(res2.sentCount).toBe(0);
  });

  it('suppresses alerts when paused and records dedup keys so resuming does not replay stale alerts', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = (name: string) => name.includes('سهير') || name.includes('محمد عيد');

    const pausedRes = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', contractor: 'AXA', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: [],
      paused: true,
      targetGroups: ['1203630@g.us'],
      sendFn,
      cairoTime: '2026-11-21 15:30',
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(pausedRes.sentCount).toBe(0);
    expect(pausedRes.suppressedCount).toBe(1);
    expect(pausedRes.notifiedKeys).toEqual(['mrn:1001']);

    // Resuming later with the same old discharge + a brand new discharge should ONLY send the new one
    const resumedRes = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', contractor: 'AXA', dischargeType: 'auto' },
        { name: 'محمد عيد نجا نجا', room: '409', mrn: '1003', contractor: 'MetLife', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: pausedRes.notifiedKeys,
      paused: false,
      targetGroups: ['1203630@g.us'],
      sendFn,
      cairoTime: '2026-11-21 16:00',
    });

    expect(sendFn).toHaveBeenCalledTimes(1);
    expect(sendFn.mock.calls[0][0]).toContain('محمد عيد نجا نجا');
    expect(resumedRes.sentCount).toBe(1);
    expect(resumedRes.notifiedKeys).toEqual(['mrn:1001', 'mrn:1003']);
  });

  it('supports dry-run mode without invoking sendFn', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const res = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', contractor: 'AXA', dischargeType: 'auto' },
      ],
      isVipFn: () => true,
      notifiedKeys: [],
      paused: false,
      dryRun: true,
      targetGroups: ['1203630@g.us'],
      sendFn,
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(res.sentCount).toBe(1);
    expect(res.notifiedKeys).toEqual(['mrn:1001']);
  });

  it('formats New VIP Patient Admitted message and deduplicates/pauses admissions', async () => {
    const msg = formatVipAdmissionMessage({
      patientName: 'سهير ابراهيم مصطفى صيام',
      roomNumber: '405 A',
      physician: 'أحمد محمود علي',
      contractor: '001 - شركة Allianz',
      cairoTime: '2026-11-21 17:20',
    });

    expect(msg).toBe(
      [
        '👑 *New VIP Patient Admitted*',
        '━━━━━━━━━━━━━━━━━━━━',
        '• *Name:* سهير ابراهيم مصطفى صيام',
        '• *Room:* 405 A',
        '• *Physician:* Dr. أحمد محمود علي',
        '• *Contractor:* Allianz',
        '• *Status:* Admitted 🏥',
        '• *Time:* 2026-11-21 17:20',
        '━━━━━━━━━━━━━━━━━━━━',
        '_Elite Hospital Occupancy Manager_',
      ].join('\n')
    );

    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = (name: string) => name.includes('سهير');

    const res = await notifyPowerBiVipAdmissions({
      admissions: [
        { name: 'سهير ابراهيم مصطفى صيام', room: '405 A', mrn: '1001', physician: 'أحمد محمود', contractor: 'Allianz' },
        { name: 'مرافق سهير', room: '405 C', mrn: '1002', contractor: 'Allianz' },
        { name: 'سهير ابراهيم مصطفى صيام', room: '323', mrn: '1003', contractor: 'Cash' },
      ],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      targetGroups: ['1203630@g.us'],
      sendFn,
      cairoTime: '2026-11-21 17:20',
    });

    expect(sendFn).toHaveBeenCalledTimes(1);
    expect(res.sentCount).toBe(1);
    expect(res.notifiedKeys).toEqual(['mrn:1001']);
  });

  it('signs and verifies HMAC-SHA256 VIP sync event payloads with replay protection', () => {
    const secret = 'test-service-role-secret';
    const rawBody = JSON.stringify({ discharges: [], admissions: [{ name: 'سهير', room: '405 A' }] });
    const nowSec = 1795274000;
    const sig = signVipSyncEventPayload(rawBody, nowSec, secret);

    expect(
      verifyVipSyncEventRequest({
        rawBody,
        timestampHeader: String(nowSec),
        signatureHeader: sig,
        secret,
        nowSec: nowSec + 10,
      })
    ).toEqual({ ok: true });

    // Tampered body
    expect(
      verifyVipSyncEventRequest({
        rawBody: rawBody + ' ',
        timestampHeader: String(nowSec),
        signatureHeader: sig,
        secret,
        nowSec: nowSec + 10,
      }).ok
    ).toBe(false);

    // Expired timestamp (> 5 min)
    expect(
      verifyVipSyncEventRequest({
        rawBody,
        timestampHeader: String(nowSec - 400),
        signatureHeader: signVipSyncEventPayload(rawBody, nowSec - 400, secret),
        secret,
        nowSec,
      }).ok
    ).toBe(false);
  });

  it('sends manual VIP discharges when includeManualDischarges is true and supports claim-before-send + release on failure', async () => {
    const claimed = new Set<string>();
    const claimKeyFn = vi.fn(async (key: string) => {
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    });
    const releaseKeyFn = vi.fn(async (key: string) => {
      claimed.delete(key);
    });

    const failingSend = vi.fn().mockRejectedValueOnce(new Error('Green API 503')).mockResolvedValueOnce(undefined);
    const isVipFn = (name: string) => name.includes('محمد عيد');
    const manualVip = { name: 'محمد عيد نجا نجا', room: '409', mrn: '1003', contractor: 'Bupa', dischargeType: 'manual' };

    // First attempt fails -> claim is released so next attempt retries
    const resFail = await notifyPowerBiVipDischarges({
      discharges: [manualVip],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      includeManualDischarges: true,
      targetGroups: ['1203630@g.us'],
      sendFn: failingSend,
      claimKeyFn,
      releaseKeyFn,
      cairoTime: '2026-11-28 15:30',
    });
    expect(resFail.sentCount).toBe(0);
    expect(releaseKeyFn).toHaveBeenCalledWith('mrn:1003');
    expect(claimed.has('mrn:1003')).toBe(false);

    // Retry succeeds and holds claim; concurrent duplicate sees claim=false and does NOT resend
    const resOk = await notifyPowerBiVipDischarges({
      discharges: [manualVip],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      includeManualDischarges: true,
      targetGroups: ['1203630@g.us'],
      sendFn: failingSend,
      claimKeyFn,
      releaseKeyFn,
      cairoTime: '2026-11-28 15:31',
    });
    expect(resOk.sentCount).toBe(1);
    expect(claimed.has('mrn:1003')).toBe(true);

    const resConcurrent = await notifyPowerBiVipDischarges({
      discharges: [manualVip],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      includeManualDischarges: true,
      targetGroups: ['1203630@g.us'],
      sendFn: failingSend,
      claimKeyFn,
      releaseKeyFn,
      cairoTime: '2026-11-28 15:31',
    });
    expect(resConcurrent.sentCount).toBe(0);
    expect(failingSend).toHaveBeenCalledTimes(2);
  });

  it('prevents background VIP auto-sends on mirror nodes via NODE_LABEL, VERCEL_NODE_LABEL, or mirror host URL', () => {
    expect(resolveDeploymentNodeLabel({ NODE_LABEL: 'mirror' })).toBe('mirror');
    expect(resolveDeploymentNodeLabel({ VERCEL_PROJECT_PRODUCTION_URL: 'elite-occu-mirror.vercel.app' })).toBe('mirror');
    expect(resolveDeploymentNodeLabel({ VERCEL_PROJECT_PRODUCTION_URL: 'elite-occu.vercel.app' })).toBe('primary');

    expect(shouldNodeRunBackgroundVipAutomation({ NODE_LABEL: 'primary' })).toBe(true);
    expect(shouldNodeRunBackgroundVipAutomation({ VERCEL_NODE_LABEL: 'primary' })).toBe(true);
    expect(shouldNodeRunBackgroundVipAutomation({})).toBe(true);
    expect(shouldNodeRunBackgroundVipAutomation({ NODE_LABEL: 'mirror' })).toBe(false);
    expect(shouldNodeRunBackgroundVipAutomation({ VERCEL_NODE_LABEL: 'mirror' })).toBe(false);
    expect(shouldNodeRunBackgroundVipAutomation({ VERCEL_PROJECT_PRODUCTION_URL: 'elite-occu-mirror.vercel.app' })).toBe(false);
    expect(shouldNodeRunBackgroundVipAutomation({ NODE_LABEL: 'mirror', VIP_AUTOMATION_ALLOW_MIRROR: 'true' })).toBe(true);
    expect(shouldNodeRunBackgroundVipAutomation({ NODE_LABEL: 'primary', VIP_AUTOMATION_DISABLED: 'true' })).toBe(false);
  });

  it('probes primary /api/ping health with caching for mirror failover decisions', async () => {
    resetPrimaryHealthCacheForTests();
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, node: 'primary' }),
    });
    const up = await isPrimaryNodeHealthy({
      primaryUrl: 'https://elite-occu.vercel.app/',
      fetchFn: okFetch as any,
    });
    expect(up).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);
    expect(okFetch.mock.calls[0][0]).toBe('https://elite-occu.vercel.app/api/ping');

    // Cached second call does not re-fetch
    const upCached = await isPrimaryNodeHealthy({
      primaryUrl: 'https://elite-occu.vercel.app/',
      fetchFn: okFetch as any,
    });
    expect(upCached).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);

    // Forced re-check detects primary outage
    const downFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const down = await isPrimaryNodeHealthy({
      primaryUrl: 'https://elite-occu.vercel.app',
      fetchFn: downFetch as any,
      force: true,
    });
    expect(down).toBe(false);
  });
});

describe('Rolling 7-day VIP deduplication across daily rollover & non-inpatient / date guards', () => {
  it('preserves keys notified within 7 days (including >24h multi-day stays) and expires entries older than 7 days', () => {
    const now = Date.UTC(2026, 11, 25, 12, 0, 0);
    const oneHourAgo = now - 60 * 60 * 1000;
    const twentyFiveHoursAgo = now - 25 * 60 * 60 * 1000;
    const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;

    const pruned = pruneRollingDedupMap(
      {
        'mrn:1001': oneHourAgo,
        'mrn:280527': twentyFiveHoursAgo,
        'mrn:9999': eightDaysAgo,
      },
      undefined,
      now,
      ROLLING_VIP_DEDUP_TTL_MS,
    );

    expect(pruned).toEqual({
      'mrn:1001': oneHourAgo,
      'mrn:280527': twentyFiveHoursAgo,
    });
    expect(getActiveDedupKeys(pruned, undefined, now)).toEqual(['mrn:1001', 'mrn:280527']);
  });

  it('migrates legacy string[] keys without timestamps so existing VIP alerts never resend', () => {
    const now = Date.UTC(2026, 11, 14, 0, 1, 0);
    const pruned = pruneRollingDedupMap(undefined, ['mrn:2002', 'name:vip patient'], now);
    expect(pruned['mrn:2002']).toBe(now);
    expect(pruned['name:vip patient']).toBe(now);
  });

  it('excludes HomeCare, Well Baby, Day Case, old multi-day admission dates, and already-discharged VIPs', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = () => true;

    const admRes = await notifyPowerBiVipAdmissions({
      admissions: [
        { name: 'جومانه اسلام', room: 'HomeCare 3', mrn: '75389', date: '25-12-2026 09:00' },
        { name: 'بنت سما احمد', room: 'Well Baby Bed 1', mrn: '280575', date: '25-12-2026 09:00' },
        { name: 'مريض يوم واحد', room: 'Day Case 1', mrn: '90001', date: '25-12-2026 09:00' },
        { name: 'فارس ابراهيم', room: 'Bed 331', mrn: '280547', date: '24-12-2026 10:06' }, // yesterday!
        { name: 'محمد عبدالوهاب', room: 'Bed 324', mrn: '280520', date: '25-12-2026 08:43' }, // already discharged today!
        { name: 'مريض جديد اليوم', room: 'Bed 401', mrn: '280999', date: '25-12-2026 14:10' }, // valid today!
      ],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      cairoToday: '2026-12-25',
      alreadyDischargedKeys: ['mrn:280520'],
      targetGroups: ['deputy@g.us'],
      sendFn,
      cairoTime: '2026-12-25 14:15',
    });

    expect(admRes.sentCount).toBe(1);
    expect(admRes.notifiedKeys).toEqual(['mrn:280999@2026-12-25']);
    expect(sendFn).toHaveBeenCalledTimes(1);
    expect(sendFn.mock.calls[0][0]).toContain('مريض جديد اليوم');

    const discRes = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'جومانه اسلام', room: 'HomeCare 3', mrn: '75389', dischargeType: 'auto' },
        { name: 'بنت سما احمد', room: 'Well Baby Bed 1', mrn: '280575', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(discRes.sentCount).toBe(0);
    expect(sendFn).toHaveBeenCalledTimes(1);
  });

  it('allows VIP readmission & re-discharge on a later date within 7 days while blocking same-stay duplicates', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = () => true;

    // Stay 1: Admitted & discharged on 2026-12-25
    const admDay1 = await notifyPowerBiVipAdmissions({
      admissions: [{ name: 'فارس ابراهيم', room: 'Bed 331', mrn: '280547', date: '25-12-2026 09:00' }],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      cairoToday: '2026-12-25',
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(admDay1.sentCount).toBe(1);
    expect(admDay1.notifiedKeys).toEqual(['mrn:280547@2026-12-25']);

    const discDay1 = await notifyPowerBiVipDischarges({
      discharges: [{ name: 'فارس ابراهيم', room: 'Bed 331', mrn: '280547', dischargeType: 'auto', dischargeDate: '25-12-2026 18:00' }],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      cairoToday: '2026-12-25',
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(discDay1.sentCount).toBe(1);
    expect(discDay1.notifiedKeys).toEqual(['mrn:280547@2026-12-25']);

    // Stay 2: Readmitted on 2026-12-27 (only 2 days later, within 7-day TTL) -> MUST alert!
    const admDay3 = await notifyPowerBiVipAdmissions({
      admissions: [{ name: 'فارس ابراهيم', room: 'Bed 402', mrn: '280547', date: '27-12-2026 11:00' }],
      isVipFn,
      notifiedKeys: admDay1.notifiedKeys,
      paused: false,
      cairoToday: '2026-12-27',
      alreadyDischargedKeys: discDay1.notifiedKeys, // discharged 2 days ago, NOT today!
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(admDay3.sentCount).toBe(1);
    expect(admDay3.notifiedKeys).toEqual(['mrn:280547@2026-12-25', 'mrn:280547@2026-12-27']);

    // Discharged again on 2026-12-28 -> MUST alert!
    const discDay4 = await notifyPowerBiVipDischarges({
      discharges: [{ name: 'فارس ابراهيم', room: 'Bed 402', mrn: '280547', dischargeType: 'auto', dischargeDate: '28-12-2026 14:00' }],
      isVipFn,
      notifiedKeys: discDay1.notifiedKeys,
      paused: false,
      cairoToday: '2026-12-28',
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(discDay4.sentCount).toBe(1);
    expect(discDay4.notifiedKeys).toEqual(['mrn:280547@2026-12-25', 'mrn:280547@2026-12-28']);
  });

  it('blocks cross-midnight replay at 00:01 AM and legacy bare-key migration duplicates while still allowing genuine readmissions within 24h', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = () => true;

    const dec25At1144 = Date.UTC(2026, 11, 25, 9, 44, 0); // 2026-12-25 11:44 Cairo
    const dec25At1526 = Date.UTC(2026, 11, 25, 13, 26, 0); // 2026-12-25 15:26 Cairo
    const dec26At0001 = Date.UTC(2026, 11, 25, 22, 1, 0); // 2026-12-26 00:01 Cairo
    const dec26At0200 = Date.UTC(2026, 11, 26, 0, 0, 0); // 2026-12-26 02:00 Cairo
    const dec26At0600 = Date.UTC(2026, 11, 26, 4, 0, 0); // 2026-12-26 06:00 Cairo

    // 1. Legacy bare key `mrn:280520` notified at 11:44 must suppress `mrn:280520@2026-12-25` at 15:26
    const sameDayMigration = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'محمد عبدالوهاب محمد احمد', room: 'Bed 324', mrn: '280520', contractor: 'Cash', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: ['mrn:280520'],
      notifiedAtMap: { 'mrn:280520': dec25At1144 },
      paused: false,
      cairoToday: '2026-12-25',
      nowMs: dec25At1526,
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(sameDayMigration.sentCount).toBe(0);
    expect(sendFn).not.toHaveBeenCalled();

    // 2. Cross-midnight replay at 2026-12-26 00:01 without dischargeDate must be suppressed
    const midnightReplay = await notifyPowerBiVipDischarges({
      discharges: [
        { name: 'محمد عبدالوهاب محمد احمد', room: 'Bed 324', mrn: '280520', contractor: 'Cash', dischargeType: 'auto' },
        { name: 'سما احمد سمير السيد', room: 'Bed 330', mrn: '280527', contractor: 'Cash', dischargeType: 'auto' },
      ],
      isVipFn,
      notifiedKeys: ['mrn:280520@2026-12-25', 'mrn:280527@2026-12-25'],
      notifiedAtMap: {
        'mrn:280520@2026-12-25': dec25At1144,
        'mrn:280527@2026-12-25': dec25At1144 + 87 * 60_000,
      },
      paused: false,
      cairoToday: '2026-12-26',
      nowMs: dec26At0001,
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(midnightReplay.sentCount).toBe(0);
    expect(sendFn).not.toHaveBeenCalled();

    // 3. Genuine readmission on 2026-12-26 (within 24h) followed by discharge MUST still alert
    const genuineReadmissionDischarge = await notifyPowerBiVipDischarges({
      discharges: [
        {
          name: 'محمد عبدالوهاب محمد احمد',
          room: 'Bed 324',
          mrn: '280520',
          contractor: 'Cash',
          dischargeType: 'auto',
          dischargeDate: '2026-12-26',
          admissionDate: '2026-12-26',
        },
      ],
      isVipFn,
      notifiedKeys: ['mrn:280520@2026-12-25'],
      notifiedAtMap: { 'mrn:280520@2026-12-25': dec25At1144 },
      admissionNotifiedAtMap: { 'mrn:280520@2026-12-26': dec26At0200 },
      paused: false,
      cairoToday: '2026-12-26',
      nowMs: dec26At0600,
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(genuineReadmissionDischarge.sentCount).toBe(1);
    expect(sendFn).toHaveBeenCalledTimes(1);
  });

  it('suppresses retroactive admission alert when pre-seeded for an already-admitted auto-VIP while still allowing future discharge alert', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const isVipFn = (name: string) => name.includes('نيفين عمرو');

    // Pre-seeded key written when WhatsApp VIP webhook matched already-admitted patient MRN 75414
    const preSeededAdmKeys = ['mrn:75414@2026-12-27'];

    // 1. Subsequent occupancy_data_refresh evaluates today's admissions -> MUST NOT fire admission alert
    const admRes = await notifyPowerBiVipAdmissions({
      admissions: [
        {
          name: 'نيفين عمرو عبدالحميد احمد',
          room: 'Bed 325',
          mrn: '75414',
          date: '27-12-2026 08:58',
          physician: 'Tarek koraitim',
          contractor: 'شركة سوميد Main',
        },
      ],
      isVipFn,
      notifiedKeys: preSeededAdmKeys,
      paused: false,
      cairoToday: '2026-12-27',
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(admRes.sentCount).toBe(0);
    expect(sendFn).not.toHaveBeenCalled();

    // 2. Later when the patient is genuinely discharged -> MUST still fire discharge alert
    const discRes = await notifyPowerBiVipDischarges({
      discharges: [
        {
          name: 'نيفين عمرو عبدالحميد احمد',
          room: 'Bed 325',
          mrn: '75414',
          contractor: 'شركة سوميد Main',
          dischargeType: 'auto',
          dischargeDate: '27-12-2026 19:00',
        },
      ],
      isVipFn,
      notifiedKeys: [],
      paused: false,
      cairoToday: '2026-12-27',
      targetGroups: ['deputy@g.us'],
      sendFn,
    });
    expect(discRes.sentCount).toBe(1);
    expect(sendFn).toHaveBeenCalledTimes(1);
  });

  describe('ER VIP admission & discharge alerts', () => {
    it('formats ER admission and discharge messages with Room: ER and omits Contractor when unavailable', () => {
      const adm = formatVipErAdmissionMessage({
        patientName: 'ساره طه السيد عبداللطيف',
        physician: 'Ahmed Hassan',
        contractor: '',
        cairoTime: '2026-12-28 00:45',
      });
      expect(adm).toBe(
        [
          '🚨👑 *VIP Patient in ER (Admitted)*',
          '━━━━━━━━━━━━━━━━━━━━',
          '• *Name:* ساره طه السيد عبداللطيف',
          '• *Room:* ER',
          '• *Physician:* Dr. Ahmed Hassan',
          '• *Status:* ER Visit Active 🚑',
          '• *Time:* 2026-12-28 00:45',
          '━━━━━━━━━━━━━━━━━━━━',
          '_Elite Hospital Occupancy Manager_',
        ].join('\n'),
      );
      expect(adm).not.toContain('Contractor');

      const disc = formatVipErDischargeMessage({
        patientName: 'ساره طه السيد عبداللطيف',
        contractor: null,
        cairoTime: '2026-12-28 01:33',
      });
      expect(disc).toBe(
        [
          '🚨👑 *VIP Patient Discharged from ER*',
          '━━━━━━━━━━━━━━━━━━━━',
          '• *Name:* ساره طه السيد عبداللطيف',
          '• *Room:* ER',
          '• *Status:* Discharged from ER ✅',
          '• *Time:* 2026-12-28 01:33',
          '━━━━━━━━━━━━━━━━━━━━',
          '_Elite Hospital Occupancy Manager_',
        ].join('\n'),
      );
      expect(disc).not.toContain('Contractor');
    });

    it('includes Contractor line on ER messages when HMIS supplies a non-empty value', () => {
      const disc = formatVipErDischargeMessage({
        patientName: 'ساره طه السيد عبداللطيف',
        contractor: '001 - شركة Allianz',
        cairoTime: '2026-12-28 01:33',
      });
      expect(disc).toContain('• *Contractor:* Allianz');
    });

    it('builds episode-scoped ER dedup keys preferring EpisodeGUID', () => {
      expect(
        buildVipErEventDedupKey(
          { episodeGuid: '760E8C4D-01D1-43C3-AA22-E22B9BC1FAAF', mrn: '279015', name: 'ساره طه' },
          '2026-12-28',
        ),
      ).toBe('er_ep:760e8c4d-01d1-43c3-aa22-e22b9bc1faaf');

      expect(
        buildVipErEventDedupKey({ mrn: '279015', name: 'ساره طه' }, '2026-12-28'),
      ).toBe('er:mrn:279015@2026-12-28');
    });

    it('deduplicates FinancialDischarge + bed vacated sharing the same EpisodeGUID across midnight', async () => {
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const isVipFn = () => true;

      const first = await notifyHmisVipErDischarges({
        discharges: [
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-123',
            room: 'ER',
            dischargeDate: '2026-12-27',
            source: 'hmis_er_financial_discharge',
          },
        ],
        isVipFn,
        notifiedKeys: [],
        paused: false,
        cairoToday: '2026-12-27',
        targetGroups: ['deputy@g.us'],
        sendFn,
      });
      expect(first.sentCount).toBe(1);
      expect(first.notifiedKeys).toEqual(['er_ep:ep-er-123']);

      // Same episode vacates bed after midnight -> must NOT send again
      const second = await notifyHmisVipErDischarges({
        discharges: [
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-123',
            room: 'ER',
            dischargeDate: '2026-12-28',
            source: 'hmis_er_bed_vacated',
          },
        ],
        isVipFn,
        notifiedKeys: first.notifiedKeys,
        paused: false,
        cairoToday: '2026-12-28',
        targetGroups: ['deputy@g.us'],
        sendFn,
      });
      expect(second.sentCount).toBe(0);
      expect(sendFn).toHaveBeenCalledTimes(1);

      // New ER visit with a new EpisodeGUID -> MUST fire
      const third = await notifyHmisVipErDischarges({
        discharges: [
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-456',
            room: 'ER',
            dischargeDate: '2026-12-28',
            source: 'hmis_er_financial_discharge',
          },
        ],
        isVipFn,
        notifiedKeys: second.notifiedKeys,
        paused: false,
        cairoToday: '2026-12-28',
        targetGroups: ['deputy@g.us'],
        sendFn,
      });
      expect(third.sentCount).toBe(1);
      expect(sendFn).toHaveBeenCalledTimes(2);
    });

    it('sends ER admission and skips companion beds while respecting atomic claims', async () => {
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const claimed = new Set<string>();
      const claimKeyFn = vi.fn(async (key: string) => {
        if (claimed.has(key)) return false;
        claimed.add(key);
        return true;
      });

      const res = await notifyHmisVipErAdmissions({
        admissions: [
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-789',
            room: 'ER',
            physician: 'Ahmed Hassan',
            admissionDate: '2026-12-28',
          },
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-789',
            room: 'ER',
            physician: 'Ahmed Hassan',
            admissionDate: '2026-12-28',
          },
          {
            name: 'ساره طه السيد عبداللطيف',
            mrn: '279015',
            episodeGuid: 'ep-er-comp',
            room: 'Companion - ER',
            physician: 'Ahmed Hassan',
            admissionDate: '2026-12-28',
          },
        ],
        isVipFn: () => true,
        notifiedKeys: [],
        paused: false,
        cairoToday: '2026-12-28',
        targetGroups: ['deputy@g.us'],
        sendFn,
        claimKeyFn,
      });
      expect(res.sentCount).toBe(1);
      expect(sendFn).toHaveBeenCalledTimes(1);
      expect(sendFn.mock.calls[0][0]).toContain('🚨👑 *VIP Patient in ER (Admitted)*');
      expect(sendFn.mock.calls[0][0]).toContain('• *Room:* ER');
    });
  });
});
