import { describe, expect, it, vi } from 'vitest';
import {
  buildOrTransferDedupKey,
  buildOrTransferDedupKeys,
  buildOrTransferEtagPart,
  classifyOrDestinationRoom,
  detectOrToRoomTransfersFromRows,
  formatOrTransferMessage,
  getOrTransferTargetGroups,
  isOrTransferWhatsappDryRun,
  isOrTransferWhatsappEnabled,
  mergeOrToRoomTransferLogs,
  normalizeOrTransferSource,
  notifyOrToRoomTransfers,
  shouldNodeRunBackgroundOrTransferAutomation,
} from './orTransferNotifier.js';
import { generateFormattedOrToRoomExcel } from './excelGenerators.js';

describe('OR to Room Transfer Notifier', () => {
  it('classifies ICU variants vs Ordinary Rooms accurately', () => {
    expect(classifyOrDestinationRoom('ICU 4')).toBe('ICU');
    expect(classifyOrDestinationRoom('VIP ICU 1')).toBe('ICU');
    expect(classifyOrDestinationRoom('SICU 2')).toBe('ICU');
    expect(classifyOrDestinationRoom('CCU 3')).toBe('ICU');
    expect(classifyOrDestinationRoom('VIP CCU 1')).toBe('ICU');
    expect(classifyOrDestinationRoom('PICU 1')).toBe('ICU');
    expect(classifyOrDestinationRoom('NICU 2')).toBe('ICU');
    expect(classifyOrDestinationRoom('Room 305')).toBe('Ordinary Room');
    expect(classifyOrDestinationRoom('401')).toBe('Ordinary Room');
  });

  it('formats the reformulated OR to Room Transfer Notification for ICU and Ordinary Room', () => {
    const icuMsg = formatOrTransferMessage({
      patientName: 'Ahmed Mohamed',
      mrn: '123456',
      fromRoom: 'OR-2',
      toRoom: 'ICU 4',
      physician: 'Khaled Hassan',
      contractor: '102 - Misr Insurance',
      cairoTime: '2026-12-13 14:35',
    });
    expect(icuMsg).toContain('🏥 *OR to Room Transfer Notification*');
    expect(icuMsg).toContain('• *Patient:* Ahmed Mohamed');
    expect(icuMsg).toContain('• *MRN:* 123456');
    expect(icuMsg).toContain('• *From:* OR-2');
    expect(icuMsg).toContain('• *To:* ICU 4 (ICU 🚨)');
    expect(icuMsg).toContain('• *Physician:* Dr. Khaled Hassan');
    expect(icuMsg).toContain('• *Time:* 2026-12-13 14:35');

    const ordMsg = formatOrTransferMessage({
      patientName: 'Mona Ali',
      mrn: '654321',
      fromRoom: 'OR-1',
      toRoom: 'Room 305',
      physician: 'Dr. Tarek',
      contractor: '',
      cairoTime: '2026-12-13 15:00',
    });
    expect(ordMsg).toContain('• *To:* Room 305 (Ordinary Room 🛏️)');
    expect(ordMsg).toContain('• *Contractor:* Cash / Self-Pay');
  });

  it('resolves GREEN_API_OR_TRANSFER_GROUP_IDS with default to GREEN_API_ELITE_BUZZ_GROUP_ID', () => {
    expect(
      getOrTransferTargetGroups({
        GREEN_API_OR_TRANSFER_GROUP_IDS: '111@g.us, 222@g.us',
        GREEN_API_ELITE_BUZZ_GROUP_ID: '999@g.us',
      }),
    ).toEqual(['111@g.us', '222@g.us']);

    expect(
      getOrTransferTargetGroups({
        GREEN_API_ELITE_BUZZ_GROUP_ID: '999@g.us',
      }),
    ).toEqual(['999@g.us']);
  });

  it('parses independent OR transfer env toggles and Primary/Mirror gateway rules', () => {
    expect(isOrTransferWhatsappEnabled({})).toBe(true);
    expect(isOrTransferWhatsappEnabled({ OR_TRANSFER_WHATSAPP_ENABLED: '0' })).toBe(false);
    expect(isOrTransferWhatsappEnabled({ OR_TRANSFER_WHATSAPP_ENABLED: 'false' })).toBe(false);
    expect(isOrTransferWhatsappDryRun({})).toBe(false);
    expect(isOrTransferWhatsappDryRun({ OR_TRANSFER_WHATSAPP_DRY_RUN: '1' })).toBe(true);

    expect(shouldNodeRunBackgroundOrTransferAutomation({ NODE_LABEL: 'primary' })).toBe(true);
    expect(shouldNodeRunBackgroundOrTransferAutomation({ NODE_LABEL: 'mirror' })).toBe(false);
    expect(
      shouldNodeRunBackgroundOrTransferAutomation({
        NODE_LABEL: 'mirror',
        OR_TRANSFER_ALLOW_MIRROR: '1',
      }),
    ).toBe(true);
  });

  it('enforces dual-key cross-source dedup (MRN + Name) so Bridge and Vercel never duplicate each other', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    const claimedKeys = new Set<string>();
    const claimKeyFn = vi.fn(async (keys: string[]) => {
      if (keys.some((k) => claimedKeys.has(k))) return false;
      keys.forEach((k) => claimedKeys.add(k));
      return true;
    });
    const releaseKeyFn = vi.fn(async (keys: string[]) => {
      keys.forEach((k) => claimedKeys.delete(k));
    });

    // Bridge sends with MRN + Name
    const bridgeRes = await notifyOrToRoomTransfers({
      transfers: [{ name: 'Ahmed Mohamed', mrn: '123456', fromRoom: 'OR-2', toRoom: 'ICU 4' }],
      notifiedKeys: [],
      enabled: true,
      dryRun: false,
      targetGroups: ['111@g.us'],
      cairoTime: '2026-12-13 14:35',
      sendFn,
      claimKeyFn,
      releaseKeyFn,
    });
    expect(bridgeRes.sentCount).toBe(1);
    expect(buildOrTransferDedupKeys({ name: 'Ahmed Mohamed', mrn: '123456', toRoom: 'ICU 4' })).toEqual([
      'mrn:123456->room:icu 4',
      'name:ahmed mohamed->room:icu 4',
    ]);
    expect(bridgeRes.notifiedKeys).toContain(buildOrTransferDedupKey({ name: 'Ahmed Mohamed', mrn: '123456', toRoom: 'ICU 4' }));

    // Vercel detects same patient WITHOUT MRN -> suppressed via shared name key!
    const vercelRes = await notifyOrToRoomTransfers({
      transfers: [{ name: 'Ahmed Mohamed', mrn: '', fromRoom: 'OR-2', toRoom: 'ICU 4' }],
      notifiedKeys: bridgeRes.notifiedKeys,
      enabled: true,
      dryRun: false,
      targetGroups: ['111@g.us'],
      sendFn,
      claimKeyFn,
      releaseKeyFn,
    });
    expect(vercelRes.sentCount).toBe(0);
    expect(sendFn).toHaveBeenCalledTimes(1);

    // Send failure releases all dual keys
    const failingSend = vi.fn().mockRejectedValue(new Error('network error'));
    const resFail = await notifyOrToRoomTransfers({
      transfers: [{ name: 'Nadia Hassan', mrn: '777777', fromRoom: 'OR-3', toRoom: '310' }],
      notifiedKeys: [],
      enabled: true,
      dryRun: false,
      targetGroups: ['111@g.us'],
      sendFn: failingSend,
      claimKeyFn,
      releaseKeyFn,
    });
    expect(resFail.sentCount).toBe(0);
    expect(releaseKeyFn).toHaveBeenCalledTimes(1);
  });

  it('suppresses without sending when paused via UI toggle and records keys', async () => {
    const sendFn = vi.fn();
    const res = await notifyOrToRoomTransfers({
      transfers: [{ name: 'Ahmed Mohamed', mrn: '123456', fromRoom: 'OR-2', toRoom: 'ICU 4' }],
      notifiedKeys: [],
      enabled: true,
      paused: true,
      dryRun: false,
      targetGroups: ['111@g.us'],
      sendFn,
    });
    expect(res.sentCount).toBe(0);
    expect(res.suppressedCount).toBe(1);
    expect(res.processedTransfers[0]?.status).toBe('paused');
    expect(sendFn).not.toHaveBeenCalled();
  });

  it('detects OR -> Ordinary Room, OR -> Recovery -> ICU, and simultaneous OR + reserved room from raw rows', () => {
    const t0 = 1_765_670_000_000;
    const c1 = detectOrToRoomTransfersFromRows(
      [
        { 'Unnamed: 1': 'OR-1', 'Unnamed: 2': '1001', 'Unnamed: 3': 'Ahmed Ali', 'Unnamed: 22': 'Dr. Tarek' },
        { 'Unnamed: 1': 'OR-2', 'Unnamed: 2': '2002', 'Unnamed: 3': 'Mona Hassan', 'Unnamed: 22': 'Dr. Khaled' },
        { 'Unnamed: 1': 'OR-3', 'Unnamed: 2': '3003', 'Unnamed: 3': 'Sami Youssef' },
        { 'Unnamed: 1': '401', 'Unnamed: 2': '3003', 'Unnamed: 3': 'Sami Youssef' },
      ],
      {},
      t0,
    );
    expect(c1.transfers).toHaveLength(0);
    expect(Object.keys(c1.updatedSightings)).toEqual(expect.arrayContaining(['mrn:1001', 'mrn:2002', 'mrn:3003']));

    const c2 = detectOrToRoomTransfersFromRows(
      [
        { 'Unnamed: 1': '305', 'Unnamed: 2': '1001', 'Unnamed: 3': 'Ahmed Ali' },
        { 'Unnamed: 1': 'Recovery', 'Unnamed: 2': '2002', 'Unnamed: 3': 'Mona Hassan' },
        { 'Unnamed: 1': '401', 'Unnamed: 2': '3003', 'Unnamed: 3': 'Sami Youssef' },
      ],
      c1.updatedSightings,
      t0 + 60_000,
    );
    expect(c2.transfers).toHaveLength(2);
    expect(c2.transfers.find((t) => t.mrn === '1001')).toMatchObject({
      fromRoom: 'OR-1',
      toRoom: '305',
      roomType: 'Ordinary Room',
    });
    expect(c2.transfers.find((t) => t.mrn === '3003')).toMatchObject({
      fromRoom: 'OR-3',
      toRoom: '401',
      roomType: 'Ordinary Room',
    });

    const c3 = detectOrToRoomTransfersFromRows(
      [{ 'Unnamed: 1': 'ICU 4', 'Unnamed: 2': '2002', 'Unnamed: 3': 'Mona Hassan' }],
      c2.updatedSightings,
      t0 + 120_000,
    );
    expect(c3.transfers).toHaveLength(1);
    expect(c3.transfers[0]).toMatchObject({
      fromRoom: 'OR-2',
      toRoom: 'ICU 4',
      roomType: 'ICU',
    });
  });

  it('triggers for OR -> any non-OR room (SICU, Day Case, Room 323, ER) while skipping OR-to-OR and companions', () => {
    const t0 = 1_765_670_000_000;
    const c1 = detectOrToRoomTransfersFromRows(
      [
        { 'Unnamed: 1': 'OR-1', 'Unnamed: 2': '4001', 'Unnamed: 3': 'Patient DayCase' },
        { 'Unnamed: 1': 'OR-2', 'Unnamed: 2': '4002', 'Unnamed: 3': 'Patient 323' },
        { 'Unnamed: 1': 'OR-3', 'Unnamed: 2': '4003', 'Unnamed: 3': 'Patient SICU' },
        { 'Unnamed: 1': 'OR-4', 'Unnamed: 2': '4004', 'Unnamed: 3': 'Patient ER' },
        { 'Unnamed: 1': 'OR-5', 'Unnamed: 2': '4005', 'Unnamed: 3': 'Patient StillOR' },
      ],
      {},
      t0,
    );

    const c2 = detectOrToRoomTransfersFromRows(
      [
        { 'Unnamed: 1': 'Day Case 1', 'Unnamed: 2': '4001', 'Unnamed: 3': 'Patient DayCase' },
        { 'Unnamed: 1': '323', 'Unnamed: 2': '4002', 'Unnamed: 3': 'Patient 323' },
        { 'Unnamed: 1': 'SICU 2', 'Unnamed: 2': '4003', 'Unnamed: 3': 'Patient SICU' },
        { 'Unnamed: 1': 'ER 2', 'Unnamed: 2': '4004', 'Unnamed: 3': 'Patient ER' },
        { 'Unnamed: 1': 'OR-6', 'Unnamed: 2': '4005', 'Unnamed: 3': 'Patient StillOR' },
      ],
      c1.updatedSightings,
      t0 + 60_000,
    );

    expect(c2.transfers).toHaveLength(4);
    expect(c2.transfers.find((t) => t.mrn === '4001')?.toRoom).toBe('DAY CASE 1');
    expect(c2.transfers.find((t) => t.mrn === '4002')?.toRoom).toBe('323');
    expect(c2.transfers.find((t) => t.mrn === '4003')).toMatchObject({ toRoom: 'SICU 2', roomType: 'ICU' });
    expect(c2.transfers.find((t) => t.mrn === '4004')?.toRoom).toBe('ER 2');
    expect(c2.transfers.find((t) => t.mrn === '4005')).toBeUndefined();
  });

  it('generates a refined OR to Room Excel sheet matching Entry/Exit/DAMA template with 90pt banner, #37474F bilingual header, zebra rows, and ICU badge', async () => {
    let capturedBannerTitle = '';
    const wb = await generateFormattedOrToRoomExcel(
      [
        {
          name: 'Ahmed Ali',
          mrn: '1001',
          fromRoom: 'OR-1',
          toRoom: 'ICU 4',
          roomType: 'ICU',
          physician: 'Dr. Khaled',
          contractor: 'Misr Insurance',
          transferTime: '2026-12-14 14:35',
        },
        {
          name: 'Mona Hassan',
          mrn: '2002',
          fromRoom: 'OR-2',
          toRoom: '305',
          roomType: 'Ordinary Room',
          physician: 'Dr. Tarek',
          contractor: '',
          transferTime: '2026-12-14 15:10',
        },
      ],
      {
        cairoDateStr: '2026-12-14',
        applyRefinedHeaderFn: async (_wb, _sh, title) => {
          capturedBannerTitle = title;
        },
      },
    );

    expect(capturedBannerTitle).toBe('OR to Room Transfers as of Monday, 14/12/2026');

    const sheet = wb.getWorksheet('OR to Room');
    expect(sheet).toBeDefined();

    // Row 1 is reserved for the 90pt hospital banner
    expect(sheet!.getRow(1).height).toBe(90);

    // Row 2 is the #37474F dark slate bilingual header bar
    const headerRow = sheet!.getRow(2);
    expect(headerRow.getCell(1).value).toBe('# / الرقم');
    expect(headerRow.getCell(2).value).toBe('From OR / من العمليات');
    expect(headerRow.getCell(5).value).toBe('Patient / اسم المريض');
    const headerFill = headerRow.getCell(2).fill as any;
    expect(headerFill?.fgColor?.argb).toBe('FF37474F');
    expect(headerRow.getCell(2).font?.name).toBe('Calibri');
    expect(headerRow.getCell(2).font?.color?.argb).toBe('FFFFFFFF');

    // Continuous data rows immediately following Row 2 with NO separator rows
    expect(sheet!.getRow(3).getCell(5).value).toBe('Ahmed Ali');
    expect(sheet!.getRow(4).getCell(5).value).toBe('Mona Hassan');
    expect((sheet!.getRow(3).getCell(4).fill as any)?.fgColor?.argb).toBe('FFFFE4E6'); // ICU highlight
    expect((sheet!.getRow(4).getCell(4).fill as any)?.fgColor?.argb).toBe('FFF1F5F9'); // Ordinary Room highlight
    expect((sheet!.getRow(3).getCell(5).fill as any)?.fgColor?.argb).toBe('FFFFFFFF'); // Zebra even
    expect((sheet!.getRow(4).getCell(5).fill as any)?.fgColor?.argb).toBe('FFF5F7F8'); // Zebra odd
    expect(sheet!.rowCount).toBe(4);
  });

  it('merges newly processed transfers onto persisted logs without wiping or duplicating', () => {
    const persisted = [
      {
        id: 'or-tr-1',
        name: 'Ahmed Ali',
        mrn: '1001',
        fromRoom: 'OR-1',
        toRoom: 'ICU 4',
        roomType: 'ICU' as const,
        physician: 'Dr. Khaled',
        contractor: 'Misr Insurance',
        transferTime: '2026-12-14 10:00',
        source: 'cloudflare' as const,
        status: 'sent' as const,
      },
    ];

    const merged = mergeOrToRoomTransferLogs(
      persisted,
      [
        // Duplicate of existing (should be skipped)
        { name: 'Ahmed Ali', mrn: '1001', fromRoom: 'OR-1', toRoom: 'ICU 4', roomType: 'ICU', status: 'sent' },
        // Brand new transfer (should be prepended)
        { name: 'Mona Hassan', mrn: '2002', fromRoom: 'OR-2', toRoom: '313', roomType: 'Ordinary Room', status: 'sent' },
      ],
      'cloudflare',
      '2026-12-14 14:27',
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      name: 'Mona Hassan',
      toRoom: '313',
      source: 'cloudflare',
      status: 'sent',
    });
    expect(merged[1].id).toBe('or-tr-1');
    expect(persisted).toHaveLength(1); // Does not mutate input
  });

  it('normalizes transfer log source and invalidates ETag part on count/pause changes', () => {
    expect(normalizeOrTransferSource('cloudflare')).toBe('cloudflare');
    expect(normalizeOrTransferSource('vercel')).toBe('vercel');
    expect(normalizeOrTransferSource('bridge')).toBe('bridge');
    expect(normalizeOrTransferSource(undefined)).toBe('bridge');

    const emptyActive = buildOrTransferEtagPart(false, []);
    const emptyPaused = buildOrTransferEtagPart(true, []);
    const oneActive = buildOrTransferEtagPart(false, [{ id: 'or-tr-1', transferTime: '2026-12-14 14:27' }]);
    const twoActive = buildOrTransferEtagPart(false, [
      { id: 'or-tr-2', transferTime: '2026-12-14 14:30' },
      { id: 'or-tr-1', transferTime: '2026-12-14 14:27' },
    ]);

    expect(emptyActive).not.toBe(emptyPaused);
    expect(emptyActive).not.toBe(oneActive);
    expect(oneActive).not.toBe(twoActive);
  });
});
