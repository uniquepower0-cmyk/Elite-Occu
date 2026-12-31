import { describe, expect, it, vi } from 'vitest';
import {
  buildOrTransferDedupKey,
  buildOrTransferDedupKeys,
  buildOrTransferEtagPart,
  classifyOrDestinationRoom,
  classifyProcedureUnit,
  classifyIcuEscalationUnit,
  detectOrToRoomTransfersFromRows,
  detectRoomToOrTransfersFromRows,
  formatOrTransferMessage,
  formatRoomToIcuMessage,
  formatVipOrToRoomMessage,
  formatVipRoomToIcuMessage,
  formatVipToOrMessage,
  getOrTransferTargetGroups,
  getRoomToIcuTargetGroups,
  getVipOrTransferTargetGroups,
  getVipRoomToIcuTargetGroups,
  isCathLabBed,
  isEligibleRoomToIcuSource,
  isEndoscopyBed,
  isOrOrRecoveryBed,
  isSicuBed,
  isOrTransferWhatsappDryRun,
  isOrTransferWhatsappEnabled,
  mergeOrToRoomTransferLogs,
  normalizeOrTransferSource,
  notifyOrToRoomTransfers,
  ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
  shouldNodeRunBackgroundOrTransferAutomation,
} from './orTransferNotifier.js';
import { pruneRollingDedupMap } from './vipDischargeNotifier.js';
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

  it('resolves OR transfer targets to Doctor Call by default and VIP OR targets to Deputy + Elite Buzz', () => {
    expect(
      getOrTransferTargetGroups({
        GREEN_API_OR_TRANSFER_GROUP_IDS: '111@g.us, 222@g.us',
        GREEN_API_DOCTOR_CALL_CHAT_ID: '333@g.us',
      }),
    ).toEqual(['111@g.us', '222@g.us']);

    expect(
      getOrTransferTargetGroups({
        GREEN_API_DOCTOR_CALL_CHAT_ID: '333@g.us',
        GREEN_API_ELITE_BUZZ_GROUP_ID: '999@g.us',
      }),
    ).toEqual(['333@g.us']);

    expect(
      getVipOrTransferTargetGroups({
        GREEN_API_DEPUTY_CHAT_ID: '555@g.us',
        GREEN_API_ELITE_BUZZ_GROUP_ID: '999@g.us',
      }),
    ).toEqual(['555@g.us', '999@g.us']);
  });

  it('formats VIP Room -> OR and VIP OR -> Room/ICU messages cleanly', () => {
    const toOr = formatVipToOrMessage({
      patientName: 'Ahmed Mohamed Ali',
      mrn: '123456',
      fromRoom: '305',
      toRoom: 'OR 2',
      physician: 'Khaled Hassan',
      contractor: 'Bupa Egypt',
      cairoTime: '2026-12-20 14:35',
    });
    expect(toOr).toContain('👑 *VIP Patient Moved to OR*');
    expect(toOr).toContain('• *Name:* Ahmed Mohamed Ali');
    expect(toOr).toContain('• *From:* 305');
    expect(toOr).toContain('• *To:* OR 2');
    expect(toOr).toContain('• *Status:* Moved to OR 🏥');

    const fromOrRoom = formatVipOrToRoomMessage({
      patientName: 'Ahmed Mohamed Ali',
      mrn: '123456',
      fromRoom: 'OR 2',
      toRoom: '305',
      physician: 'Khaled Hassan',
      contractor: 'Bupa Egypt',
      cairoTime: '2026-12-20 16:10',
    });
    expect(fromOrRoom).toContain('👑 *VIP Patient Returned from OR*');
    expect(fromOrRoom).toContain('• *To:* 305 (Ordinary Room 🛏️)');
    expect(fromOrRoom).toContain('• *Status:* Transferred to Room ✅');

    const fromOrIcu = formatVipOrToRoomMessage({
      patientName: 'Ahmed Mohamed Ali',
      mrn: '123456',
      fromRoom: 'OR 2',
      toRoom: 'ICU 1',
      cairoTime: '2026-12-20 16:10',
    });
    expect(fromOrIcu).toContain('• *To:* ICU 1 (ICU 🚨)');
    expect(fromOrIcu).toContain('• *Status:* Transferred to ICU 🚨');
  });

  it('routes VIP Room <-> OR to Deputy + Elite Buzz while routing all OR -> Room (including VIP) to Doctor Call', async () => {
    const sent: Array<{ message: string; groups: string[] }> = [];
    const sendFn = vi.fn(async (message: string, groups: string[]) => {
      sent.push({ message, groups });
    });
    const isVipFn = (name: string) => name.includes('VIP');

    const res = await notifyOrToRoomTransfers({
      transfers: [
        // 1. Ordinary Room -> OR: should NOT send
        { name: 'Ordinary Patient', mrn: '101', fromRoom: '301', toRoom: 'OR 1', direction: 'room_to_or' },
        // 2. VIP Room -> OR: should send VIP card to Deputy + Elite Buzz ONLY
        { name: 'VIP Patient', mrn: '202', fromRoom: '305', toRoom: 'OR 2', direction: 'room_to_or' },
        // 3. Ordinary OR -> Room: should send standard card to Doctor Call ONLY
        { name: 'Ordinary Patient', mrn: '101', fromRoom: 'OR 1', toRoom: '301', direction: 'or_to_room' },
        // 4. VIP OR -> Room: should send standard card to Doctor Call AND VIP card to Deputy + Elite Buzz
        { name: 'VIP Patient', mrn: '202', fromRoom: 'OR 2', toRoom: '305', direction: 'or_to_room' },
      ],
      notifiedKeys: [],
      enabled: true,
      paused: false,
      dryRun: false,
      targetGroups: ['doctor@g.us'],
      vipTargetGroups: ['deputy@g.us', 'buzz@g.us'],
      isVipFn,
      cairoTime: '2026-12-20 16:10',
      sendFn,
    });

    expect(res.sentCount).toBe(3); // VIP Room->OR + Ordinary OR->Room + VIP OR->Room
    expect(sent).toHaveLength(4); // 1 (VIP Room->OR) + 1 (Ord OR->Room) + 2 (VIP OR->Room to Doctor Call + Deputy/Buzz)
    expect(sent[0]).toMatchObject({ groups: ['deputy@g.us', 'buzz@g.us'] });
    expect(sent[0].message).toContain('👑 *VIP Patient Moved to OR*');
    expect(sent[1]).toMatchObject({ groups: ['doctor@g.us'] });
    expect(sent[1].message).toContain('🏥 *OR to Room Transfer Notification*');
    expect(sent[1].message).toContain('Ordinary Patient');
    expect(sent[2]).toMatchObject({ groups: ['doctor@g.us'] });
    expect(sent[2].message).toContain('🏥 *OR to Room Transfer Notification*');
    expect(sent[2].message).toContain('VIP Patient');
    expect(sent[3]).toMatchObject({ groups: ['deputy@g.us', 'buzz@g.us'] });
    expect(sent[3].message).toContain('👑 *VIP Patient Returned from OR*');

    // Shared pause toggle suppresses VIP Room -> OR as well
    const pausedRes = await notifyOrToRoomTransfers({
      transfers: [
        { name: 'VIP Patient 2', mrn: '303', fromRoom: '401', toRoom: 'OR 3', direction: 'room_to_or' },
      ],
      notifiedKeys: [],
      enabled: true,
      paused: true,
      dryRun: false,
      targetGroups: ['doctor@g.us'],
      vipTargetGroups: ['deputy@g.us', 'buzz@g.us'],
      isVipFn,
      sendFn,
    });
    expect(pausedRes.sentCount).toBe(0);
    expect(pausedRes.suppressedCount).toBe(1);
  });

  it('detects Room -> OR transitions from raw snapshots', () => {
    const t0 = 1_765_670_000_000;
    const prevRows = [
      { 'Unnamed: 1': '305', 'Unnamed: 2': '2001', 'Unnamed: 3': 'VIP Ahmed', 'Unnamed: 22': 'Dr. Khaled' },
      { 'Unnamed: 1': 'OR-1', 'Unnamed: 2': '2002', 'Unnamed: 3': 'Already In OR' },
    ];
    const currRows = [
      { 'Unnamed: 1': 'OR-2', 'Unnamed: 2': '2001', 'Unnamed: 3': 'VIP Ahmed', 'Unnamed: 22': 'Dr. Khaled' },
      { 'Unnamed: 1': 'OR-1', 'Unnamed: 2': '2002', 'Unnamed: 3': 'Already In OR' },
    ];
    const moves = detectRoomToOrTransfersFromRows(currRows, {}, t0, undefined, prevRows);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({
      name: 'VIP Ahmed',
      mrn: '2001',
      fromRoom: '305',
      toRoom: 'OR-2',
      direction: 'room_to_or',
    });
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
      'burst:mrn:123456->or_to_room',
      'name:ahmed mohamed->room:icu 4',
      'burst:name:ahmed mohamed->or_to_room',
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
      t0 + 15 * 60_000,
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
      t0 + 20 * 60_000,
    );
    expect(c3.transfers).toHaveLength(1);
    expect(c3.transfers[0]).toMatchObject({
      fromRoom: 'OR-2',
      toRoom: 'ICU 4',
      roomType: 'ICU',
    });
  });

  it('suppresses brief simultaneous Room+OR pre-assignment flickers and requires 2-poll confirmation when minMissingPolls=2', () => {
    const t0 = 1_765_670_000_000;
    const prevRows = [
      { 'Unnamed: 1': 'Bed 310', 'Unnamed: 2': '275802', 'Unnamed: 3': 'سوزان شكري صالح محمد' },
    ];
    // Poll 1: Patient holds BOTH Bed 310 and OR - 5 simultaneously (HMIS pre-assignment) -> deferred!
    const simRows = [
      { 'Unnamed: 1': 'Bed 310', 'Unnamed: 2': '275802', 'Unnamed: 3': 'سوزان شكري صالح محمد' },
      { 'Unnamed: 1': 'OR - 5', 'Unnamed: 2': '275802', 'Unnamed: 3': 'سوزان شكري صالح محمد' },
    ];
    const r2oPoll1 = detectRoomToOrTransfersFromRows(simRows, {}, t0, undefined, prevRows);
    expect(r2oPoll1).toHaveLength(0);
    const orPoll1 = detectOrToRoomTransfersFromRows(simRows, {}, t0, undefined, prevRows, { minMissingPolls: 2 });
    expect(orPoll1.transfers).toHaveLength(0);

    // Poll 2 (3 min later): OR - 5 vanished, still in Bed 310 (same room, <10 min dwell, confirmCount=1) -> NO false return alert!
    const backRows = [
      { 'Unnamed: 1': 'Bed 310', 'Unnamed: 2': '275802', 'Unnamed: 3': 'سوزان شكري صالح محمد' },
    ];
    const orPoll2 = detectOrToRoomTransfersFromRows(backRows, orPoll1.updatedSightings, t0 + 3 * 60_000, undefined, simRows, { minMissingPolls: 2 });
    expect(orPoll2.transfers).toHaveLength(0);
    const orPoll3 = detectOrToRoomTransfersFromRows(backRows, orPoll2.updatedSightings, t0 + 6 * 60_000, undefined, backRows, { minMissingPolls: 2 });
    expect(orPoll3.transfers).toHaveLength(0);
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

  it('uses a 6-hour OR transfer cooldown so next-day surgeries (same OR & room) alert while same-surgery retries stay deduped', () => {
    expect(ROLLING_OR_TRANSFER_DEDUP_TTL_MS).toBe(6 * 60 * 60 * 1000);
    const day1At4pm = Date.UTC(2026, 11, 25, 14, 0, 0); // 16:00 Cairo
    const twoHoursLater = day1At4pm + 2 * 60 * 60 * 1000;
    const nextMorning10am = day1At4pm + 18 * 60 * 60 * 1000; // 10:00 Cairo next day (<24h, >6h)

    const initialMap = {
      'to_or:mrn:275802->or:or - 5': day1At4pm,
      'mrn:275802->room:310': day1At4pm,
    };

    // 2 hours later: still deduplicated
    expect(Object.keys(pruneRollingDedupMap(initialMap, undefined, twoHoursLater, ROLLING_OR_TRANSFER_DEDUP_TTL_MS))).toHaveLength(2);
    // 18 hours later (next morning): expired so tomorrow's OR trip fires cleanly!
    expect(Object.keys(pruneRollingDedupMap(initialMap, undefined, nextMorning10am, ROLLING_OR_TRANSFER_DEDUP_TTL_MS))).toHaveLength(0);
  });

  it('deduplicates ICU Bed 5 vs ICU 5 across Vercel and Bridge without false positives on distinct beds', async () => {
    const { normalizeRoomForKey, OR_TRANSFER_BURST_DEDUP_TTL_MS } = await import('./orTransferNotifier');

    // Equivalent room labels MUST normalize identically
    expect(normalizeRoomForKey('ICU Bed 5')).toBe('icu 5');
    expect(normalizeRoomForKey('ICU 5')).toBe('icu 5');
    expect(normalizeRoomForKey('ICU - 5')).toBe('icu 5');
    expect(normalizeRoomForKey('ICU Bed 05')).toBe('icu 5');
    expect(normalizeRoomForKey('ICU Room 5')).toBe('icu 5');
    expect(normalizeRoomForKey('SICU Bed 2')).toBe('sicu 2');
    expect(normalizeRoomForKey('SICU 2')).toBe('sicu 2');
    expect(normalizeRoomForKey('OR - 3')).toBe('or 3');
    expect(normalizeRoomForKey('OR3')).toBe('or 3');
    expect(normalizeRoomForKey('Bed 307')).toBe('307');
    expect(normalizeRoomForKey('Room 307')).toBe('307');
    expect(normalizeRoomForKey('Room 301-A')).toBe('301 a');
    expect(normalizeRoomForKey('301A')).toBe('301 a');

    // Distinct beds/units MUST NEVER collide (zero false positives)
    expect(normalizeRoomForKey('ICU 5')).not.toBe(normalizeRoomForKey('ICU 6'));
    expect(normalizeRoomForKey('ICU Bed 5')).not.toBe(normalizeRoomForKey('SICU Bed 5'));
    expect(normalizeRoomForKey('ICU VIP 1')).not.toBe(normalizeRoomForKey('ICU 1'));
    expect(normalizeRoomForKey('Bed 305')).not.toBe(normalizeRoomForKey('ICU Bed 5'));
    expect(normalizeRoomForKey('Room 301 A')).not.toBe(normalizeRoomForKey('Room 301 B'));
    expect(normalizeRoomForKey('Room 402')).not.toBe(normalizeRoomForKey('Room 402 B'));
    expect(normalizeRoomForKey('OR - 3')).not.toBe(normalizeRoomForKey('OR - 4'));

    // Exact production race: Vercel sends "ICU 5", Bridge sends "ICU Bed 5" 4s later
    const sentMessages: string[] = [];
    const sendFn = vi.fn(async (msg: string) => { sentMessages.push(msg); });
    const first = await notifyOrToRoomTransfers({
      transfers: [{
        name: 'عمر احمد موسي قاسم',
        mrn: '276481',
        fromRoom: 'OR - 3',
        toRoom: 'ICU 5',
        roomType: 'ICU',
        direction: 'or_to_room',
        physician: 'Hany sameer',
        contractor: 'Agiba Petroleum Company',
      }],
      notifiedKeys: [],
      enabled: true,
      targetGroups: ['doctor-call@g.us'],
      vipTargetGroups: ['deputy@g.us'],
      isVipFn: () => true,
      sendFn,
    });
    expect(first.sentCount).toBe(1);

    const second = await notifyOrToRoomTransfers({
      transfers: [{
        name: 'عمر احمد موسي قاسم',
        mrn: '276481',
        fromRoom: 'OR - 3',
        toRoom: 'ICU Bed 5',
        roomType: 'ICU',
        direction: 'or_to_room',
        physician: 'Hany sameer',
        contractor: 'Agiba Petroleum Company',
      }],
      notifiedKeys: first.notifiedKeys,
      enabled: true,
      targetGroups: ['doctor-call@g.us'],
      vipTargetGroups: ['deputy@g.us'],
      isVipFn: () => true,
      sendFn,
    });
    expect(second.sentCount).toBe(0);

    // Opposite direction (room_to_or) for same patient is NOT blocked by or_to_room burst key
    const oppositeDir = await notifyOrToRoomTransfers({
      transfers: [{
        name: 'عمر احمد موسي قاسم',
        mrn: '276481',
        fromRoom: 'ICU Bed 5',
        toRoom: 'OR - 3',
        direction: 'room_to_or',
        physician: 'Hany sameer',
        contractor: 'Agiba Petroleum Company',
      }],
      notifiedKeys: first.notifiedKeys,
      enabled: true,
      targetGroups: ['doctor-call@g.us'],
      vipTargetGroups: ['deputy@g.us'],
      isVipFn: () => true,
      sendFn,
    });
    expect(oppositeDir.sentCount).toBe(1);

    // Different patient returning from OR to same ICU 5 is NOT blocked
    const otherPatient = await notifyOrToRoomTransfers({
      transfers: [{
        name: 'مريض اخر مختلف تماما',
        mrn: '999888',
        fromRoom: 'OR - 3',
        toRoom: 'ICU Bed 5',
        roomType: 'ICU',
        direction: 'or_to_room',
        physician: 'Hany sameer',
        contractor: 'Cash',
      }],
      notifiedKeys: first.notifiedKeys,
      enabled: true,
      targetGroups: ['doctor-call@g.us'],
      vipTargetGroups: ['deputy@g.us'],
      isVipFn: () => false,
      sendFn,
    });
    expect(otherPatient.sentCount).toBe(1);

    // Burst key expires after 10 minutes while canonical room key stays active for 6 hours
    const t0 = Date.UTC(2026, 11, 26, 16, 38, 0);
    const mapAtT0 = pruneRollingDedupMap({}, first.notifiedKeys, t0, ROLLING_OR_TRANSFER_DEDUP_TTL_MS);
    const after5m = pruneRollingDedupMap(mapAtT0, undefined, t0 + 5 * 60 * 1000, ROLLING_OR_TRANSFER_DEDUP_TTL_MS);
    expect(Object.keys(after5m).some((k) => k.startsWith('burst:'))).toBe(true);
    const after11m = pruneRollingDedupMap(mapAtT0, undefined, t0 + OR_TRANSFER_BURST_DEDUP_TTL_MS + 60_000, ROLLING_OR_TRANSFER_DEDUP_TTL_MS);
    expect(Object.keys(after11m).some((k) => k.startsWith('burst:'))).toBe(false);
    expect(Object.keys(after11m)).toContain('mrn:276481->room:icu 5');
  });

  describe('Cath Lab to Room & Endoscopy to Room transfers', () => {
    it('classifies Cath Lab and Endoscopy beds separately from OR', () => {
      expect(isCathLabBed('Cath Lab Operation Theatre')).toBe(true);
      expect(isCathLabBed('Cath Lab Operation Theatre 2')).toBe(true);
      expect(isEndoscopyBed('Endoscopy Operation Theatre')).toBe(true);
      expect(isOrOrRecoveryBed('Cath Lab Operation Theatre')).toBe(false);
      expect(isOrOrRecoveryBed('Endoscopy Operation Theatre')).toBe(false);
      expect(classifyProcedureUnit('Cath Lab Operation Theatre')).toBe('CATH_LAB');
      expect(classifyProcedureUnit('Endoscopy Operation Theatre')).toBe('ENDOSCOPY');
      expect(classifyProcedureUnit('OR-2')).toBe('OR');
      expect(classifyProcedureUnit('414')).toBeNull();
    });

    it('formats Cath Lab and Endoscopy standard & VIP return messages accurately', () => {
      const cathStd = formatOrTransferMessage({
        patientName: 'محمد أحمد علي حسن',
        mrn: '281096',
        fromRoom: 'Cath Lab Operation Theatre',
        toRoom: 'CCU Bed 2',
        physician: 'Sherif Zidan',
        contractor: 'Allianz',
        cairoTime: '2026-12-28 14:30',
      });
      expect(cathStd).toContain('🫀 *Cath Lab to Room Transfer Notification*');
      expect(cathStd).toContain('• *From:* Cath Lab Operation Theatre');
      expect(cathStd).toContain('• *To:* CCU Bed 2 (ICU 🚨)');

      const endoStd = formatOrTransferMessage({
        patientName: 'فاطمة محمود إبراهيم',
        mrn: '281104',
        fromRoom: 'Endoscopy Operation Theatre',
        toRoom: '414',
        physician: 'Khaled Mansour',
        contractor: '',
        cairoTime: '2026-12-28 14:30',
      });
      expect(endoStd).toContain('🩺 *Endoscopy to Room Transfer Notification*');
      expect(endoStd).toContain('• *From:* Endoscopy Operation Theatre');
      expect(endoStd).toContain('• *To:* 414 (Ordinary Room 🛏️)');

      const cathVip = formatVipOrToRoomMessage({
        patientName: 'محمد أحمد علي حسن',
        mrn: '281096',
        fromRoom: 'Cath Lab Operation Theatre',
        toRoom: 'CCU Bed 2',
        physician: 'Sherif Zidan',
        contractor: 'Allianz',
        cairoTime: '2026-12-28 14:30',
      });
      expect(cathVip).toContain('👑 *VIP Patient Returned from Cath Lab*');
      expect(cathVip).toContain('• *Status:* Transferred to ICU 🚨');

      const endoVip = formatVipOrToRoomMessage({
        patientName: 'فاطمة محمود إبراهيم',
        mrn: '281104',
        fromRoom: 'Endoscopy Operation Theatre',
        toRoom: '414',
        physician: 'Khaled Mansour',
        contractor: '',
        cairoTime: '2026-12-28 14:30',
      });
      expect(endoVip).toContain('👑 *VIP Patient Returned from Endoscopy*');
      expect(endoVip).toContain('• *Status:* Transferred to Room ✅');
    });

    it('detects Cath Lab -> Recovery -> CCU preserving Cath Lab unit and uses unit-scoped dedup keys', () => {
      const t0 = 1_798_450_000_000;
      const step1 = detectOrToRoomTransfersFromRows(
        [{ bed: 'Cath Lab Operation Theatre', name: 'أحمد حسن', mrn: '281096', physician: 'Dr. Sherif', contractor: 'Allianz' }],
        {},
        t0,
        ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
        [],
        { minMissingPolls: 2 },
      );
      expect(step1.transfers).toHaveLength(0);

      // Moves to Recovery -> still tracked, original Cath Lab room & unit preserved
      const step2 = detectOrToRoomTransfersFromRows(
        [{ bed: 'Recovery 1', name: 'أحمد حسن', mrn: '281096', physician: 'Dr. Sherif', contractor: 'Allianz' }],
        step1.updatedSightings,
        t0 + 180_000,
        ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
        [],
        { minMissingPolls: 2 },
      );
      expect(step2.transfers).toHaveLength(0);
      expect(step2.updatedSightings['mrn:281096']?.orRoom).toBe('CATH LAB OPERATION THEATRE');
      expect(step2.updatedSightings['mrn:281096']?.procedureUnit).toBe('CATH_LAB');

      // Appears in CCU Bed 2: poll 1 waits for minMissingPolls=2, poll 2 emits transfer
      const step3 = detectOrToRoomTransfersFromRows(
        [{ bed: 'CCU Bed 2', name: 'أحمد حسن', mrn: '281096', physician: 'Dr. Sherif', contractor: 'Allianz' }],
        step2.updatedSightings,
        t0 + 360_000,
        ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
        [],
        { minMissingPolls: 2 },
      );
      expect(step3.transfers).toHaveLength(0);

      const step4 = detectOrToRoomTransfersFromRows(
        [{ bed: 'CCU Bed 2', name: 'أحمد حسن', mrn: '281096', physician: 'Dr. Sherif', contractor: 'Allianz' }],
        step3.updatedSightings,
        t0 + 540_000,
        ROLLING_OR_TRANSFER_DEDUP_TTL_MS,
        [],
        { minMissingPolls: 2 },
      );
      expect(step4.transfers).toHaveLength(1);
      expect(step4.transfers[0]).toMatchObject({
        fromRoom: 'CATH LAB OPERATION THEATRE',
        toRoom: 'CCU 2',
        roomType: 'ICU',
        procedureUnit: 'CATH_LAB',
      });

      const cathKeys = buildOrTransferDedupKeys({
        mrn: '281096',
        name: 'أحمد حسن',
        fromRoom: 'Cath Lab Operation Theatre',
        toRoom: 'CCU Bed 2',
        procedureUnit: 'CATH_LAB',
      });
      const orKeys = buildOrTransferDedupKeys({
        mrn: '281096',
        name: 'أحمد حسن',
        fromRoom: 'OR-1',
        toRoom: 'CCU Bed 2',
      });
      expect(cathKeys[0]).toBe('cath_lab:mrn:281096->room:ccu 2');
      expect(cathKeys.some((k) => orKeys.includes(k))).toBe(false);
    });

    it('sends VIP Moved to Endoscopy/Cath Lab (Deputy + Elite Buzz) AND standard Doctor Call + VIP return for Endoscopy', async () => {
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const res = await notifyOrToRoomTransfers({
        transfers: [
          {
            name: 'فاطمة محمود إبراهيم',
            mrn: '281104',
            fromRoom: '414',
            toRoom: 'Endoscopy Operation Theatre',
            direction: 'room_to_or',
          },
          {
            name: 'فاطمة محمود إبراهيم',
            mrn: '281104',
            fromRoom: 'Endoscopy Operation Theatre',
            toRoom: '414',
            procedureUnit: 'ENDOSCOPY',
            physician: 'Khaled Mansour',
            contractor: 'Cash',
          },
          {
            name: 'عوض قاسم يادم القاسي',
            mrn: '280356',
            fromRoom: 'ICU Bed 4',
            toRoom: 'Cath Lab Operation Theatre',
            direction: 'room_to_or',
          },
        ],
        notifiedKeys: [],
        enabled: true,
        paused: false,
        targetGroups: ['doctor_call@g.us'],
        vipTargetGroups: ['deputy@g.us', 'elite_buzz@g.us'],
        isVipFn: () => true,
        cairoTime: '2026-12-28 14:30',
        sendFn,
      });

      // VIP Moved to Endoscopy (1) + Endoscopy Return (Doctor Call + VIP Deputy/Elite Buzz = 2 calls, 1 event) + VIP Moved to Cath Lab (1)
      expect(res.sentCount).toBe(3);
      expect(sendFn).toHaveBeenCalledTimes(4);
      expect(sendFn.mock.calls[0][1]).toEqual(['deputy@g.us', 'elite_buzz@g.us']);
      expect(sendFn.mock.calls[0][0]).toContain('👑 *VIP Patient Moved to Endoscopy*');
      expect(sendFn.mock.calls[1][1]).toEqual(['doctor_call@g.us']);
      expect(sendFn.mock.calls[1][0]).toContain('🩺 *Endoscopy to Room Transfer Notification*');
      expect(sendFn.mock.calls[2][1]).toEqual(['deputy@g.us', 'elite_buzz@g.us']);
      expect(sendFn.mock.calls[2][0]).toContain('👑 *VIP Patient Returned from Endoscopy*');
      expect(sendFn.mock.calls[3][1]).toEqual(['deputy@g.us', 'elite_buzz@g.us']);
      expect(sendFn.mock.calls[3][0]).toContain('👑 *VIP Patient Moved to Cath Lab*');
    });
  });

  describe('Room / SICU to ICU / CCU / NICU / PICU escalation alerts', () => {
    it('classifies VIP ICU, GICU, VIP CCU, CCU, NICU, PICU while excluding SICU', () => {
      expect(classifyIcuEscalationUnit('ICU VIP 2')).toBe('VIP ICU');
      expect(classifyIcuEscalationUnit('ICU Bed 5')).toBe('GICU');
      expect(classifyIcuEscalationUnit('VIP CCU')).toBe('VIP CCU');
      expect(classifyIcuEscalationUnit('CCU Bed 2')).toBe('CCU');
      expect(classifyIcuEscalationUnit('NICU Bed 1')).toBe('NICU');
      expect(classifyIcuEscalationUnit('PICU Bed 3')).toBe('PICU');
      expect(classifyIcuEscalationUnit('SICU Bed 2')).toBeNull();
      expect(isSicuBed('SICU Bed 2')).toBe(true);
      expect(classifyIcuEscalationUnit('Room 414')).toBeNull();
    });

    it('validates eligible sources: Ordinary Room -> all 6 units, SICU -> ICU/CCU only, excludes ER/OR/lateral ICU', () => {
      expect(isEligibleRoomToIcuSource('Room 414', 'VIP ICU')).toBe(true);
      expect(isEligibleRoomToIcuSource('Room 414', 'NICU')).toBe(true);
      expect(isEligibleRoomToIcuSource('Room 414', 'PICU')).toBe(true);
      expect(isEligibleRoomToIcuSource('SICU Bed 2', 'GICU')).toBe(true);
      expect(isEligibleRoomToIcuSource('SICU Bed 2', 'VIP CCU')).toBe(true);
      expect(isEligibleRoomToIcuSource('SICU Bed 2', 'CCU')).toBe(true);
      expect(isEligibleRoomToIcuSource('SICU Bed 2', 'NICU')).toBe(false);
      expect(isEligibleRoomToIcuSource('ER Bed 1', 'GICU')).toBe(false);
      expect(isEligibleRoomToIcuSource('OR-2', 'VIP ICU')).toBe(false);
      expect(isEligibleRoomToIcuSource('Cath Lab Operation Theatre', 'CCU')).toBe(false);
      expect(isEligibleRoomToIcuSource('ICU Bed 3', 'VIP ICU')).toBe(false);
      expect(isEligibleRoomToIcuSource('CCU Bed 1', 'VIP CCU')).toBe(false);
    });

    it('routes non-VIP to Elite Buzz + Doctor Call and VIP to ALL 3 groups with ONLY the VIP message', async () => {
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const res = await notifyOrToRoomTransfers({
        transfers: [
          // 1. Non-VIP Ordinary Room -> CCU -> Elite Buzz + Doctor Call (standard Room to ICU)
          {
            name: 'أحمد عادي',
            mrn: '281001',
            fromRoom: 'Room 414',
            toRoom: 'CCU Bed 2',
            direction: 'room_to_icu',
            physician: 'Sherif Zidan',
            contractor: 'Allianz',
          },
          // 2. Non-VIP SICU -> GICU -> Elite Buzz + Doctor Call (SICU to ICU header)
          {
            name: 'خالد جراحي',
            mrn: '281002',
            fromRoom: 'SICU Bed 2',
            toRoom: 'ICU Bed 5',
            direction: 'room_to_icu',
            physician: 'Tarek Ali',
            contractor: 'Cash',
          },
          // 3. VIP Ordinary Room -> VIP ICU -> ALL 3 groups receive ONLY VIP message (1 call!)
          {
            name: 'ساره طه VIP',
            mrn: '281003',
            fromRoom: 'Room 405',
            toRoom: 'ICU VIP 2',
            direction: 'room_to_icu',
            physician: 'Sherif Zidan',
            contractor: 'Allianz',
          },
          // 4. Excluded: Room -> SICU (must NOT send)
          {
            name: 'مريض سيكيو',
            mrn: '281004',
            fromRoom: 'Room 301',
            toRoom: 'SICU Bed 1',
            direction: 'room_to_icu',
          },
          // 5. Excluded: ER -> GICU (must NOT send)
          {
            name: 'مريض طوارئ',
            mrn: '281005',
            fromRoom: 'ER Bed 1',
            toRoom: 'ICU Bed 4',
            direction: 'room_to_icu',
          },
        ],
        notifiedKeys: [],
        enabled: true,
        paused: false,
        roomToIcuTargetGroups: ['elite_buzz@g.us', 'doctor_call@g.us'],
        vipRoomToIcuTargetGroups: ['elite_buzz@g.us', 'doctor_call@g.us', 'deputy@g.us'],
        isVipFn: (n) => n.includes('VIP'),
        cairoTime: '2026-12-28 17:45',
        sendFn,
      });

      expect(res.sentCount).toBe(3);
      expect(sendFn).toHaveBeenCalledTimes(3);

      // Call 1: Non-VIP Room -> CCU
      expect(sendFn.mock.calls[0][1]).toEqual(['elite_buzz@g.us', 'doctor_call@g.us']);
      expect(sendFn.mock.calls[0][0]).toContain('🚨 *Room to ICU Transfer Notification*');
      expect(sendFn.mock.calls[0][0]).toContain('• *To:* CCU Bed 2 (CCU 🚨)');

      // Call 2: Non-VIP SICU -> GICU
      expect(sendFn.mock.calls[1][1]).toEqual(['elite_buzz@g.us', 'doctor_call@g.us']);
      expect(sendFn.mock.calls[1][0]).toContain('🚨 *SICU to ICU Transfer Notification*');
      expect(sendFn.mock.calls[1][0]).toContain('• *From:* SICU Bed 2');
      expect(sendFn.mock.calls[1][0]).toContain('• *To:* ICU Bed 5 (GICU 🚨)');

      // Call 3: VIP Room -> VIP ICU -> ALL 3 groups receive the VIP message only
      expect(sendFn.mock.calls[2][1]).toEqual(['elite_buzz@g.us', 'doctor_call@g.us', 'deputy@g.us']);
      expect(sendFn.mock.calls[2][0]).toContain('🚨👑 *VIP Patient Transferred to ICU*');
      expect(sendFn.mock.calls[2][0]).toContain('• *Status:* Escalated to VIP ICU 🚨');

      // Re-sending same batch -> 0 duplicates
      const replay = await notifyOrToRoomTransfers({
        transfers: [
          {
            name: 'ساره طه VIP',
            mrn: '281003',
            fromRoom: 'Room 405',
            toRoom: 'ICU VIP 2',
            direction: 'room_to_icu',
          },
        ],
        notifiedKeys: res.notifiedKeys,
        enabled: true,
        paused: false,
        roomToIcuTargetGroups: ['elite_buzz@g.us', 'doctor_call@g.us'],
        vipRoomToIcuTargetGroups: ['elite_buzz@g.us', 'doctor_call@g.us', 'deputy@g.us'],
        isVipFn: () => true,
        sendFn,
      });
      expect(replay.sentCount).toBe(0);
      expect(sendFn).toHaveBeenCalledTimes(3);
    });
  });
});
