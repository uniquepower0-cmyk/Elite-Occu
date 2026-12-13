import { describe, it, expect, vi } from 'vitest';
import {
  buildVipDischargeKey,
  formatVipDischargeMessage,
  formatVipAdmissionMessage,
  normalizeContractorForVipAlert,
  notifyPowerBiVipDischarges,
  notifyPowerBiVipAdmissions,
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

describe('Rolling 24-hour VIP deduplication across daily rollover', () => {
  it('preserves keys notified within 24 hours and expires older entries', () => {
    const now = Date.UTC(2026, 11, 14, 0, 5, 0); // 00:05 after rollover
    const oneHourAgo = now - 60 * 60 * 1000; // 23:05 before rollover
    const twentyFiveHoursAgo = now - 25 * 60 * 60 * 1000;

    const pruned = pruneRollingDedupMap(
      {
        'mrn:1001': oneHourAgo,
        'mrn:9999': twentyFiveHoursAgo,
      },
      undefined,
      now,
      ROLLING_VIP_DEDUP_TTL_MS,
    );

    expect(pruned).toEqual({ 'mrn:1001': oneHourAgo });
    expect(getActiveDedupKeys(pruned, undefined, now)).toEqual(['mrn:1001']);
  });

  it('migrates legacy string[] keys without timestamps so existing VIP alerts never resend', () => {
    const now = Date.UTC(2026, 11, 14, 0, 1, 0);
    const pruned = pruneRollingDedupMap(undefined, ['mrn:2002', 'name:vip patient'], now);
    expect(pruned['mrn:2002']).toBe(now);
    expect(pruned['name:vip patient']).toBe(now);
  });
});
