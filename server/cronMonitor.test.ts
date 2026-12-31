import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  CronMonitorHistoryStore,
  MAX_CRON_HISTORY_RUNS,
  buildEmptyProcedureWhatsAppNotice,
  buildEmptyOpdWhatsAppNotice,
  buildMorning9amItems,
  buildEarlyDischarge215amItems,
  buildNight1150pmItems,
  buildMidnight1230amVipSbarItems,
  extractSbarAuthorAndTimestamp,
  formatDateTimeDisplay12h,
  formatVipSbarMessageChunks,
  isAuthorizedCronRequest,
  type CronRunRecord,
} from './services/cronMonitorService.js';
import {
  generateSimpleOrListJpeg,
  generateProcedureListJpeg,
  generateVacantRoomsAscendingJpeg,
  generateOpdScheduleJpeg,
  generateInsuredNonCashJpeg,
  generateEarlyDischargeCasesJpeg,
  parseEarlyDischargeRoomTokens,
} from './services/sheetImageGenerator.js';

describe('cronMonitorService', () => {
  const originalSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    delete process.env.CRON_SECRET;
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  });

  it('builds exact Arabic empty-case WhatsApp notices for Endoscopy, Cath Lab, and OPD', () => {
    expect(buildEmptyProcedureWhatsAppNotice('endoscopy', '2026-12-03')).toBe(
      'لا يوجد حالات مناظير مجدولة ليوم الخميس ٣ ديسمبر ٢٠٢٦'
    );
    expect(buildEmptyProcedureWhatsAppNotice('endoscopy', '2026-12-04')).toBe(
      'لا يوجد حالات مناظير مجدولة ليوم الجمعة ٤ ديسمبر ٢٠٢٦'
    );
    expect(buildEmptyProcedureWhatsAppNotice('cathlab', '2026-12-03')).toBe(
      'لا يوجد حالات قسطرة مجدولة ليوم الخميس ٣ ديسمبر ٢٠٢٦'
    );
    expect(buildEmptyProcedureWhatsAppNotice('cathlab', '2026-12-04')).toBe(
      'لا يوجد حالات قسطرة مجدولة ليوم الجمعة ٤ ديسمبر ٢٠٢٦'
    );
    expect(buildEmptyOpdWhatsAppNotice('2026-12-04')).toBe(
      'العيادات الخارجية متوقفة ليوم الجمعة ٤ ديسمبر ٢٠٢٦'
    );
  });

  it('configures 2:15 AM, 9:00 AM, and 11:50 PM bundles according to final schedule and recipient routing', () => {
    const earlyDischarge = buildEarlyDischarge215amItems();
    expect(earlyDischarge).toEqual([
      { key: 'early_discharge_cases', dayMode: 'today', targets: ['elite_buzz', 'doctor_call'] },
    ]);

    const morning = buildMorning9amItems();
    expect(morning).toEqual([
      { key: 'vip_sbar_text', dayMode: 'today', targets: ['deputy'] },
    ]);

    const night = buildNight1150pmItems();
    const byKey = Object.fromEntries(night.map((i) => [i.key, i.dayMode]));
    expect(byKey).toEqual({
      combined_sheets: 'today',
      insured_non_cash: 'today',
      simple_or_list: 'tomorrow',
      endoscopy_list: 'tomorrow',
      cathlab_list: 'tomorrow',
      opd_schedule: 'tomorrow',
      empty_rooms_ascending: 'today',
      vip_cases_text: 'today',
    });

    const targetsByKey = Object.fromEntries(night.map((i) => [i.key, i.targets]));
    expect(targetsByKey).toEqual({
      combined_sheets: ['deputy'],
      insured_non_cash: ['elite_buzz'],
      simple_or_list: ['deputy', 'doctor_call'],
      endoscopy_list: ['deputy'],
      cathlab_list: ['deputy'],
      opd_schedule: ['deputy'],
      empty_rooms_ascending: ['elite_buzz'],
      vip_cases_text: ['deputy'],
    });
    expect(night.find((i) => i.key === 'combined_sheets')?.partTargets).toEqual({
      occupancy: ['deputy', 'doctor_call'],
    });
  });

  it('parses multi-word Power BI bed names and legacy space-separated room lists cleanly', () => {
    expect(
      parseEarlyDischargeRoomTokens('Bed 404 B\nBed 406\nNICU Bed 1\nWell Baby Bed 7')
    ).toEqual(['BED 404 B', 'BED 406', 'NICU BED 1', 'WELL BABY BED 7']);

    expect(parseEarlyDischargeRoomTokens('406 412 418')).toEqual(['406', '412', '418']);
    expect(parseEarlyDischargeRoomTokens('Bed 404 B, 406; NICU Bed 1')).toEqual([
      'BED 404 B',
      '406',
      'NICU BED 1',
    ]);
  });

  it('generates a valid JPEG for Early Discharge Cases grouped by zone', async () => {
    const res = await generateEarlyDischargeCasesJpeg(
      [
        {
          zoneName: '4th Floor',
          badgeColor: '#EF6C00',
          rowColor: '#FFF5EB',
          items: [
            {
              room: 'Bed 406',
              formattedRoom: '406',
              accommodationCategory: 'مميز جنوبي',
              name: 'أحمد محمود',
              contractor: 'MetLife',
              responsibleOfficer: 'Officer A',
              specialty: 'Pediatrics',
              formattedDate: '25/12/2026',
            },
          ],
        },
        {
          zoneName: 'Closed Units',
          badgeColor: '#AD1457',
          rowColor: '#FFEBEF',
          items: [
            {
              room: 'NICU Bed 1',
              formattedRoom: 'NICU 1',
              accommodationCategory: 'NICU',
              name: 'طفل ريان',
              contractor: 'Cash',
              responsibleOfficer: '-',
              specialty: 'Pediatrics',
              formattedDate: '24/12/2026',
            },
          ],
        },
      ],
      '2026-12-28'
    );
    expect(res.count).toBe(2);
    expect(res.buffer.length).toBeGreaterThan(5000);
    // JPEG magic bytes FF D8 FF
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
    expect(res.buffer[2]).toBe(0xff);
  });

  it('extracts SBAR author and date+time from colAI/notes and falls back to colAG', () => {
    const parsed = extractSbarAuthorAndTimestamp({
      colAI: 'Eyad  Abo Elenean  Abdo  AbdelFattah - 2026-10-07 01:02:06 - Situation: Post-op',
      colAG: '10/7/26 1:01',
    });
    expect(parsed.writtenBy).toBe('Eyad Abo Elenean Abdo AbdelFattah');
    expect(parsed.updatedDateTime).toBe('07/10/2026 01:02 AM');

    const fallback = extractSbarAuthorAndTimestamp({
      colAG: '10/7/26 0:30',
    });
    expect(fallback.writtenBy).toBe('');
    expect(fallback.updatedDateTime).toBe('07/10/2026 12:30 AM');
    expect(formatDateTimeDisplay12h('2026-12-04 00:30:00')).toBe('04/12/2026 12:30 AM');
  });

  it('formats VIP SBAR text cleanly with one patient per message and splits extra-long individual notes', () => {
    const single = formatVipSbarMessageChunks(
      [
        {
          patientName: 'أحمد محمود',
          room: 'ICU VIP 2',
          physician: 'Dr. Tarek',
          writtenBy: 'Amr Mohamed Fawzy Mohamed',
          updatedDateTime: '04/12/2026 12:30 AM',
          sbarText: 'Stable post-op',
        },
      ],
      '04/12/2026 09:00 AM'
    );
    expect(single).toHaveLength(1);
    expect(single[0]).toContain('*VIP Case SBAR Medical Update (04/12/2026 09:00 AM)*');
    expect(single[0]).toContain('*أحمد محمود* | ICU VIP 2');
    expect(single[0]).toContain('Physician: Dr. Tarek');
    expect(single[0]).toContain('Written by: Amr Mohamed Fawzy Mohamed');
    expect(single[0]).toContain('Updated: 04/12/2026 12:30 AM');
    expect(single[0]).toContain('SBAR: Stable post-op');

    const perPatient = formatVipSbarMessageChunks(
      [
        { patientName: 'Patient 1', room: '301', sbarText: 'Short note 1' },
        { patientName: 'Patient 2', room: '302', sbarText: 'Short note 2' },
      ],
      '04/12/2026 09:00 AM'
    );
    expect(perPatient).toHaveLength(2);
    expect(perPatient[0]).toContain('— 1/2');
    expect(perPatient[0]).toContain('*Patient 1* | 301');
    expect(perPatient[0]).not.toContain('Patient 2');
    expect(perPatient[1]).toContain('— 2/2');
    expect(perPatient[1]).toContain('*Patient 2* | 302');
    expect(perPatient[1]).not.toContain('Patient 1');
  });

  it('validates CRON_SECRET via Bearer token, x-cron-secret header, or query secret', () => {
    expect(isAuthorizedCronRequest({ headers: {}, query: {} })).toBe(true);

    process.env.CRON_SECRET = 'super-secret-token';
    expect(isAuthorizedCronRequest({ headers: {}, query: {} })).toBe(false);
    expect(isAuthorizedCronRequest({ headers: { authorization: 'Bearer wrong' }, query: {} })).toBe(false);
    expect(isAuthorizedCronRequest({ headers: { authorization: 'Bearer super-secret-token' }, query: {} })).toBe(true);
    expect(isAuthorizedCronRequest({ headers: { 'x-cron-secret': 'super-secret-token' }, query: {} })).toBe(true);
    expect(isAuthorizedCronRequest({ headers: {}, query: { secret: 'super-secret-token' } })).toBe(true);
  });

  it('caps history at MAX_CRON_HISTORY_RUNS and tracks per-day idempotency', async () => {
    let storedData: any = null;
    const mockSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: storedData ? { data: storedData } : null, error: null }),
          }),
        }),
        upsert: async (row: any) => {
          storedData = row.data;
          return { error: null };
        },
      }),
    };

    const store = new CronMonitorHistoryStore(mockSupabase);
    expect(await store.hasAutoRunForDate('whatsapp_morning', '2026-12-03')).toBe(false);

    for (let i = 0; i < MAX_CRON_HISTORY_RUNS + 5; i++) {
      const rec: CronRunRecord = {
        id: `run_${i}`,
        jobKey: i === 0 ? 'whatsapp_morning' : 'manual_whatsapp',
        label: `Run ${i}`,
        triggerSource: i === 0 ? 'cron_job_org' : 'manual_ui',
        triggeredBy: 'cron',
        startedAt: new Date().toISOString(),
        cairoTime: '2026-12-03 09:00:00',
        durationMs: 1200,
        status: 'success',
        sentImages: 4,
        sentTexts: 1,
        skippedCount: 0,
        summary: `Summary ${i}`,
      };
      await store.recordRun(rec, i === 0 ? '2026-12-03' : undefined);
    }

    const state = await store.read(true);
    expect(state.runs.length).toBe(MAX_CRON_HISTORY_RUNS);
    expect(state.runs[0].id).toBe(`run_${MAX_CRON_HISTORY_RUNS + 4}`);
    expect(await store.hasAutoRunForDate('whatsapp_morning', '2026-12-03')).toBe(true);
    expect(await store.hasAutoRunForDate('whatsapp_morning', '2026-12-04')).toBe(false);

    // Atomic claim-before-send prevents concurrent double-runs and supports release on total failure
    expect(await store.claimAutoRunForDate('whatsapp_morning', '2026-12-04')).toBe(true);
    expect(await store.claimAutoRunForDate('whatsapp_morning', '2026-12-04')).toBe(false);
    await store.releaseAutoRunForDate('whatsapp_morning', '2026-12-04');
    expect(await store.claimAutoRunForDate('whatsapp_morning', '2026-12-04')).toBe(true);
  });
});

describe('New Sheet JPEG Generators', () => {
  it('generates valid JPEG for Simple OR List', async () => {
    const res = await generateSimpleOrListJpeg(
      [
        {
          orListDate: '2026-12-03',
          startTime: '09:00',
          endTime: '10:30',
          orRoom: 'OR 1',
          patientName: 'Ahmed Mohamed Ali',
          engOperationName: 'Laparoscopic Cholecystectomy',
          surgeonName: 'Dr. Tarek Hassan',
          caseType: 'HC',
          dischargeStatus: 'Admitted / منوم',
        },
      ],
      '2026-12-03'
    );
    expect(res.count).toBe(1);
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
    expect(res.buffer[2]).toBe(0xff);
  });

  it('generates valid JPEGs for Endoscopy and Cath Lab', async () => {
    const endo = await generateProcedureListJpeg(
      'endoscopy',
      [
        {
          procedureDate: '2026-12-03',
          startTime: '10:00',
          endTime: '10:45',
          patientName: 'Mona Ibrahim',
          engOperationName: 'Upper GI Endoscopy',
          surgeonName: 'Dr. Khaled',
          contractorName: 'AXA',
          caseType: 'DC',
        },
      ],
      '2026-12-03'
    );
    expect(endo.count).toBe(1);
    expect(endo.buffer[0]).toBe(0xff);
    expect(endo.buffer[1]).toBe(0xd8);

    const cath = await generateProcedureListJpeg(
      'cathlab',
      [
        {
          procedureDate: '2026-12-04',
          startTime: '11:00',
          endTime: '12:00',
          patientName: 'Mahmoud Saeed',
          engOperationName: 'Coronary Angiography',
          surgeonName: 'Dr. Sherif',
          contractorName: 'Cash',
          caseType: 'HC',
        },
      ],
      '2026-12-04'
    );
    expect(cath.count).toBe(1);
    expect(cath.buffer[0]).toBe(0xff);
    expect(cath.buffer[1]).toBe(0xd8);
  });

  it('generates valid JPEG for Empty Rooms (Ascending by Floor & Room)', async () => {
    const sampleOccupancyRows = [
      ['Title'],
      ['Sub'],
      ['Room', 'Patient', 'Doctor', 'Contractor', 'Date'],
      ['301', 'Patient A', 'Dr A', 'Cash', '2026-12-03'],
      ['401 A', 'Patient B', 'Dr B', 'Cash', '2026-12-03'],
    ];
    const res = await generateVacantRoomsAscendingJpeg(
      sampleOccupancyRows,
      '2026-12-03',
      () => 'Single Room'
    );
    expect(res.count).toBeGreaterThan(0);
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
  });

  it('generates valid JPEG for OPD Schedule', async () => {
    const res = await generateOpdScheduleJpeg(
      [
        {
          id: 'opd-1',
          opdDate: '2026-12-03',
          dayName: 'Thursday',
          specialty: 'Cardiology',
          doctorNameEn: 'Dr. Tarek Hassan',
          doctorNameAr: 'د. طارق حسن',
          startTime: '10:00 AM',
          endTime: '02:00 PM',
          startMinutes: 600,
          endMinutes: 840,
          supervisoryLevel: 'Consultant',
          maxOccupancy: 20,
          clinicLocation: 'Main Center',
        } as any,
      ],
      '2026-12-03'
    );
    expect(res.count).toBe(1);
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
  });

  it('generates valid JPEG for Insured & Non-Cash Patients', async () => {
    const res = await generateInsuredNonCashJpeg(
      [
        {
          room: '306',
          name: 'Mona Ibrahim',
          physician: 'Dr. Khaled',
          contractor: 'AXA Egypt',
          date: '2026-12-03',
        },
      ],
      '2026-12-03',
      () => true
    );
    expect(res.count).toBe(1);
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
  });
});
