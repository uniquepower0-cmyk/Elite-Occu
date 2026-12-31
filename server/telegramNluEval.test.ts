import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  matchFastPathIntent,
  detectUserLanguage,
  extractEntities,
  normalizeArabicText,
  resolveRelativeDate,
  validateAndRepairToolArgs,
  formatFriendlyError,
  type FastPathIntent,
  type UserLanguage,
} from './services/telegramNlu';
import { queryHospitalData } from './services/telegramDataBridge';
import {
  NemotronAgentService,
  sanitizeReplyText,
  type NemotronToolExecutors,
} from './services/nemotronAgentService';

// Fixed reference date: Tuesday, 2026-12-01 14:00 Africa/Cairo (12:00 UTC)
const REF_NOW = new Date('2026-12-01T12:00:00Z');

describe('Telegram NLU Eval Suite (65+ realistic messages)', () => {
  // 1. Fast-path routing & false-positive guard (24 cases)
  const fastPathCases: Array<[string, FastPathIntent | null]> = [
    // Exact & slash
    ['Refined', 'refined'],
    ['/refined', 'refined'],
    ['/Refined@EliteHospitalBot', 'refined'],
    ['Duty', 'duty'],
    ['/duty', 'duty'],
    ['whatsapp', 'whatsapp'],
    ['image', 'image'],
    ['/start', 'help'],
    ['/help', 'help'],
    // Typos
    ['refind', 'refined'],
    ['refiend', 'refined'],
    ['duti', 'duty'],
    ['watsapp', 'whatsapp'],
    ['whatsap', 'whatsapp'],
    ['imge', 'image'],
    ['images', 'image'],
    // Natural phrases (English, Arabic, Franco-Arabic)
    ['send refined sheet', 'refined'],
    ['give me the refined combined report', 'refined'],
    ['duty manager sheet', 'duty'],
    ['whatsapp it', 'whatsapp'],
    ['send to mazingers', 'whatsapp'],
    ['send combined images to mazingers', 'image'],
    ['ابعت الريفايند', 'refined'],
    ['ابعت الصور', 'image'],
    ['ابعت واتساب', 'whatsapp'],
    ['eb3at refined', 'refined'],
    ['eb3at whatsapp', 'whatsapp'],
    ['مساعدة', 'help'],
    // False-positive guards: MUST return null so Nemotron handles them!
    ['Refined sheet for yesterday', null],
    ['Duty manager patients in ICU', null],
    ['Refined occupancy for 2026-11-28', null],
    ['How many VIP patients today?', null],
    ['Check whatsapp status', null],
    ['Send me the vacant rooms sheet', null],
  ];

  it.each(fastPathCases)('fast-path "%s" -> %s', (input, expected) => {
    expect(matchFastPathIntent(input)).toBe(expected);
  });

  // 2. Date extraction in Africa/Cairo (12 cases)
  const dateCases: Array<[string, { isoDate?: string; month?: string }]> = [
    ['OR list today', { isoDate: '2026-12-01' }],
    ['OR list yesterday', { isoDate: '2026-11-30' }],
    ['and tomorrow?', { isoDate: '2026-12-02' }],
    ['day before yesterday', { isoDate: '2026-11-29' }],
    ['3 days ago', { isoDate: '2026-11-28' }],
    ['in 2 days', { isoDate: '2026-12-03' }],
    ['last Sunday', { isoDate: '2026-11-29' }],
    ['next Thursday', { isoDate: '2026-12-03' }],
    ['report for 28/11/2026', { isoDate: '2026-11-28' }],
    ['history 2026-11-25', { isoDate: '2026-11-25' }],
    ['عمليات امبارح', { isoDate: '2026-11-30' }],
    ['عمليات بكرة', { isoDate: '2026-12-02' }],
    ['MTD occupancy last month', { month: '2026-11' }],
    ['this month cumulative OR', { month: '2026-12' }],
  ];

  it.each(dateCases)('date entity "%s"', (input, expected) => {
    const res = resolveRelativeDate(input, REF_NOW);
    if (expected.isoDate) expect(res.isoDate).toBe(expected.isoDate);
    if (expected.month) expect(res.month).toBe(expected.month);
  });

  // 3. Entity extraction: rooms, MRNs, specialties, sections, reports, follow-ups (18 cases)
  const entityCases: Array<{
    msg: string;
    lang?: UserLanguage;
    room?: string;
    mrn?: string;
    specialty?: string;
    section?: string;
    reportId?: string;
    isFollowUp?: boolean;
  }> = [
    { msg: 'What is the SBAR plan for ICU VIP 6?', lang: 'en', room: 'ICU VIP 6', section: 'medical_plans' },
    { msg: 'Who is in SICU 3 right now?', lang: 'en', room: 'SICU 3' },
    { msg: 'Check room 401 A', lang: 'en', room: '401 A' },
    { msg: 'مين في غرفة 306؟', lang: 'ar', room: '306' },
    { msg: 'Lookup MRN 268359', lang: 'en', mrn: '268359' },
    { msg: 'How many cardio patients are admitted?', lang: 'en', specialty: 'Cardiology' },
    { msg: 'كم مريض في قسم القلب؟', lang: 'ar', specialty: 'Cardiology' },
    { msg: 'kam 7ala fe el3enaya?', lang: 'mixed', specialty: 'ICU' },
    { msg: 'Show me ortho and peds occupancy', lang: 'en', specialty: 'Orthopedic Surgery' },
    { msg: 'Who is exceeding ALOS?', lang: 'en', section: 'exceeding_alos' },
    { msg: 'Longest stay patients', lang: 'en', section: 'los_ranking' },
    { msg: 'Any empty rooms available?', lang: 'en', section: 'vacant_rooms' },
    { msg: 'فيه غرف فاضية؟', lang: 'ar', section: 'vacant_rooms' },
    { msg: 'kam 3amaleyat bokra?', lang: 'mixed', section: 'or_schedule' },
    { msg: 'ghaseel elnharda kam?', lang: 'mixed', section: 'dialysis' },
    { msg: 'Send me the vacant rooms sheet', lang: 'en', reportId: 'vacant_by_category' },
    { msg: 'Download cath lab excel', lang: 'en', reportId: 'cathlab_refined' },
    { msg: 'Send me dr mounir occupancy sheet', lang: 'en', reportId: 'dr_mounir_occupancy' },
    { msg: 'ابعتلي شيت دكتور منير', lang: 'ar', reportId: 'dr_mounir_occupancy' },
    { msg: 'and tomorrow?', lang: 'en', isFollowUp: true },
    { msg: 'طب وبكرة؟', lang: 'ar', isFollowUp: true },
    { msg: 'send it as excel', lang: 'en', isFollowUp: true },
  ];

  it.each(entityCases)('entities for "$msg"', (tc) => {
    const e = extractEntities(tc.msg, REF_NOW);
    if (tc.lang) expect(e.language).toBe(tc.lang);
    if (tc.room) expect(e.rooms).toContain(tc.room);
    if (tc.mrn) expect(e.mrns).toContain(tc.mrn);
    if (tc.specialty) expect(e.specialties).toContain(tc.specialty);
    if (tc.section) expect(e.suggestedSection).toBe(tc.section);
    if (tc.reportId) expect(e.suggestedReportId).toBe(tc.reportId);
    if (tc.isFollowUp !== undefined) expect(e.isFollowUp).toBe(tc.isFollowUp);
  });

  // 4. Tool arg validation & auto-repair (10 cases)
  it('validates and auto-repairs bad section names, report IDs, relative dates, and follow-up pronouns', () => {
    // Bad section synonym + relative date + specialty shorthand
    const r1 = validateAndRepairToolArgs(
      'get_hospital_data',
      { section: 'inpatients', date: 'yesterday', search_query: 'cardio' },
      undefined,
      REF_NOW
    );
    expect(r1.valid).toBe(true);
    expect(r1.args).toEqual({
      section: 'occupancy',
      date: '2026-11-30',
      search_query: 'Cardiology',
    });

    // Fuzzy typo on section name
    const r2 = validateAndRepairToolArgs('get_hospital_data', { section: 'vacant_roms' }, undefined, REF_NOW);
    expect(r2.args.section).toBe('vacant_rooms');

    // Bad report_id synonym
    const r3 = validateAndRepairToolArgs(
      'download_report',
      { report_id: 'cath_lab', date: 'tomorrow' },
      undefined,
      REF_NOW
    );
    expect(r3.valid).toBe(true);
    expect(r3.args).toEqual({ report_id: 'cathlab_refined', date: '2026-12-02' });

    // Unknown unrepairable report_id returns valid:false
    const r4 = validateAndRepairToolArgs('download_report', { report_id: 'nonexistent_xyz_999' }, undefined, REF_NOW);
    expect(r4.valid).toBe(false);

    // Follow-up pronoun resolution for lookup_patient ("that room")
    const r5 = validateAndRepairToolArgs(
      'lookup_patient',
      { query: 'that room' },
      { lastRoom: 'ICU VIP 6', lastTool: 'lookup_patient' },
      REF_NOW
    );
    expect(r5.valid).toBe(true);
    expect(r5.args.query).toBe('ICU VIP 6');

    // Follow-up mode normalization for send_whatsapp_report
    const r6 = validateAndRepairToolArgs('send_whatsapp_report', { mode: 'images' }, undefined, REF_NOW);
    expect(r6.args.mode).toBe('refined_images');
  });

  // 5. Language detection & friendly errors & reply sanitization
  it('detects languages, formats friendly errors in EN/AR, and sanitizes <think> + raw JSON', () => {
    expect(detectUserLanguage('How many beds?')).toBe('en');
    expect(detectUserLanguage('كم سرير فاضي؟')).toBe('ar');
    expect(detectUserLanguage('كم حالة في ICU؟')).toBe('mixed');
    expect(detectUserLanguage('kam 7ala fady?')).toBe('mixed');

    expect(formatFriendlyError(new Error('The operation was aborted (timeout)'), 'en')).toContain('timed out');
    expect(formatFriendlyError(new Error('The operation was aborted (timeout)'), 'ar')).toContain('الطلب طول');
    expect(formatFriendlyError(new Error('WhatsApp instance is not connected'), 'en')).toContain('Green API');
    expect(formatFriendlyError(new Error('NVIDIA_API_KEY missing'), 'en')).toContain('Refined');

    expect(sanitizeReplyText('<think>plan</think>\n- Active: 60')).toBe('- Active: 60');
    expect(sanitizeReplyText('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
});

describe('NemotronAgentService multi-turn follow-up context & arg repair integration', () => {
  const originalKey = process.env.NVIDIA_API_KEY;
  let agent: NemotronAgentService;
  let executors: NemotronToolExecutors;

  beforeEach(() => {
    process.env.NVIDIA_API_KEY = 'nvapi-test-key';
    agent = new NemotronAgentService();
    executors = {
      getHospitalData: vi.fn().mockResolvedValue({ section: 'or_schedule', totalCases: 9, items: [] }),
      lookupPatient: vi.fn().mockResolvedValue({ query: 'ICU VIP 6', inpatientDetails: [{ name: 'Shafiq', room: 'ICU VIP 6' }] }),
      getSystemHealth: vi.fn().mockResolvedValue({ gateway: { activeTarget: 'primary' } }),
      downloadReport: vi.fn().mockResolvedValue({
        buffer: Buffer.from('xlsx'),
        fileName: 'OR_Combined_Report.xlsx',
        label: 'OR Combined Report',
      }),
      getGatewayPingStatus: vi.fn().mockResolvedValue({ activeTarget: 'primary' }),
      sendWhatsAppReport: vi.fn().mockResolvedValue({ success: true }),
    };
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = originalKey;
  });

  it('persists lastContext across turns so follow-up "that room" resolves to ICU VIP 6 without Supabase', async () => {
    const fakeFetch = vi
      .fn()
      // Turn 1: tool call lookup_patient("ICU VIP 6")
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'c1',
                      type: 'function',
                      function: { name: 'lookup_patient', arguments: JSON.stringify({ query: 'ICU VIP 6' }) },
                    },
                  ],
                },
              },
            ],
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ICU VIP 6 has patient Shafiq.' } }] }),
      })
      // Turn 2: follow-up where model passes pronoun "that room" -> auto-repaired to "ICU VIP 6"!
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'c2',
                      type: 'function',
                      function: { name: 'lookup_patient', arguments: JSON.stringify({ query: 'that room' }) },
                    },
                  ],
                },
              },
            ],
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'SBAR plan for ICU VIP 6 is stable.' } }] }),
      });

    await agent.chat(9001, 'Who is in ICU VIP 6?', executors, fakeFetch as any);
    const turn2 = await agent.chat(9001, 'What is the medical plan for that room?', executors, fakeFetch as any);

    expect(executors.lookupPatient).toHaveBeenNthCalledWith(1, 'ICU VIP 6');
    expect(executors.lookupPatient).toHaveBeenNthCalledWith(2, 'ICU VIP 6');
    expect(turn2.replyText).toContain('ICU VIP 6');

    // Verify Turn 2 system prompt included [Previous Turn Context]
    const turn2ReqBody = JSON.parse(fakeFetch.mock.calls[2][1].body);
    expect(turn2ReqBody.messages[0].content).toContain('[Previous Turn Context]');
    expect(turn2ReqBody.messages[0].content).toContain('room=ICU VIP 6');
  });

  // 7. Egyptian Arabic NLU, Orthographic Normalization, Ordinals & 49-Admitted Parity (20+ extra cases)
  it('normalizes Arabic orthography and Arabic-Indic numerals', () => {
    expect(normalizeArabicText('أحمد موسى ٣٠٦ غرفة إستقبال')).toBe('احمد موسي 306 غرفه استقبال');
  });

  const egyptianDateCases: Array<[string, string]> = [
    ['عمليات بعد بكرة', '2026-12-03'],
    ['تقرير أول امبارح', '2026-11-29'],
    ['إشغال من ٣ أيام', '2026-11-28'],
    ['عمليات الأحد اللي فات', '2026-11-29'],
    ['عمليات الخميس الجاي', '2026-12-03'],
  ];

  it.each(egyptianDateCases)('Egyptian Arabic date "%s" -> %s', (input, expectedIso) => {
    expect(resolveRelativeDate(input, REF_NOW).isoDate).toBe(expectedIso);
  });

  const egyptianEntityCases: Array<{
    msg: string;
    room?: string;
    specialty?: string;
    section?: string;
    reportId?: string;
  }> = [
    { msg: 'مين في غرفة ٣٠٦؟', room: '306' },
    { msg: 'فيه كام حالة في الحضانات دلوقتي؟', specialty: 'NICU' },
    { msg: 'كام حالة في رعاية القلب؟', specialty: 'CCU' },
    { msg: 'إيه أخبار الرعاية الجراحية؟', specialty: 'SICU' },
    { msg: 'ابعت شيت العمليات', reportId: 'or_combined' },
    { msg: 'ابعت شيت الغرف الفاضية', reportId: 'vacant_by_category' },
    { msg: 'ابعت شيت الغسيل', reportId: 'dialysis' },
    { msg: 'فيه غرف فاضية في الدور التالت؟', section: 'vacant_rooms' },
  ];

  it.each(egyptianEntityCases)('Egyptian entity "$msg"', (tc) => {
    const hints = extractEntities(tc.msg, REF_NOW);
    if (tc.room) expect(hints.rooms).toContain(tc.room);
    if (tc.specialty) expect(hints.specialties).toContain(tc.specialty);
    if (tc.section) expect(hints.suggestedSection).toBe(tc.section);
    if (tc.reportId) expect(hints.suggestedReportId).toBe(tc.reportId);
  });

  it('resolves ordinal follow-ups ("أول واحد" / "second one") from lastPatientsList', () => {
    const ctx = {
      lastPatientsList: [
        { name: 'أحمد محمد علي', room: '401 A', mrn: '1001' },
        { name: 'سارة خالد', room: 'ICU VIP 6', mrn: '1002' },
      ],
    };
    const r1 = validateAndRepairToolArgs('lookup_patient', { query: 'أول واحد' }, ctx);
    expect(r1.valid).toBe(true);
    expect(r1.args.query).toBe('أحمد محمد علي');

    const r2 = validateAndRepairToolArgs('lookup_patient', { query: 'second one' }, ctx);
    expect(r2.valid).toBe(true);
    expect(r2.args.query).toBe('سارة خالد');
  });

  it('maps "send it as excel" follow-up to the default report for the previous section', () => {
    const r1 = validateAndRepairToolArgs(
      'download_report',
      { report_id: 'it' },
      { lastSection: 'or_schedule' }
    );
    expect(r1.valid).toBe(true);
    expect(r1.args.report_id).toBe('or_combined');

    const r2 = validateAndRepairToolArgs(
      'download_report',
      { report_id: '' },
      { lastSection: 'vacant_rooms' }
    );
    expect(r2.valid).toBe(true);
    expect(r2.args.report_id).toBe('vacant_by_category');
  });

  it('reports exact admitted inpatient count (excluding HomeCare, Dialysis, Well Baby, Cath Lab, Endoscopy, Day Case, OR)', async () => {
    const fakeApp: any = (req: any, res: any) => {
      const path = String(req.url || '');
      const sendJson = (payload: any) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      if (path.startsWith('/api/reports/refined-combined-preview')) {
        return sendJson({
          activePatients: [
            // 2 genuine admitted inpatients
            { room: '401 A', mrn: '1001', name: 'أحمد محمد', department: 'Cardiology', doctor: 'Dr. A', los: 1, contractor: 'Bupa' },
            { room: 'ICU VIP 6', mrn: '1002', name: 'سارة خالد', department: 'Internal Medicine', doctor: 'Dr. B', los: 3, contractor: 'Cash' },
            // 5 non-inpatient rows that MUST be excluded from admittedInpatientsCount
            { room: 'HomeCare 1', mrn: '2001', name: 'Home Patient', department: 'HomeCare', doctor: 'Dr. C', los: 1, contractor: 'Cash' },
            { room: 'Dialysis 2', mrn: '2002', name: 'Dialysis Patient', department: 'Nephrology', doctor: 'Dr. D', los: 0, contractor: 'Bupa' },
            { room: 'Well Baby 1', mrn: '2003', name: 'Newborn Baby', department: 'Pediatrics', doctor: 'Dr. E', los: 1, contractor: 'Cash' },
            { room: 'Cath Lab 1', mrn: '2004', name: 'Cath Patient', department: 'Cardiology', doctor: 'Dr. F', los: 0, contractor: 'Cash' },
            { room: 'OR 1', mrn: '2005', name: 'OR Patient', department: 'Surgery', doctor: 'Dr. G', los: 0, contractor: 'Cash' },
          ],
          entries: [],
          dialysis: [],
          discharged: [],
          debts: [],
          transfers: [],
        });
      }
      if (path.startsWith('/api/occupancy/data')) {
        return sendJson({
          lastUpdated: '2026-12-01T12:00:00Z',
          losData: [
            { room: '401 A', mrn: '1001', name: 'أحمد محمد', specialty: 'Cardiology', doctor: 'Dr. A', los: 1, contractor: 'Bupa' },
            { room: 'ICU VIP 6', mrn: '1002', name: 'سارة خالد', specialty: 'Internal Medicine', doctor: 'Dr. B', los: 3, contractor: 'Cash' },
          ],
        });
      }
      if (path.startsWith('/api/occupancy/vacant-rooms')) {
        return sendJson({
          totalVacant: 2,
          byCategory: {
            Single: ['305'],
            VIP: ['410'],
          },
        });
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    };

    const summary: any = await queryHospitalData(fakeApp, 'summary');
    // Must report 2 true admitted inpatients (matching losData), NOT 7 raw rows!
    expect(summary.counts.admittedInpatientsCount).toBe(2);
    expect(summary.counts.excludedNonInpatientsCount).toBe(5);

    const occ: any = await queryHospitalData(fakeApp, 'occupancy');
    expect(occ.admittedInpatientsCount).toBe(2);
    expect(occ.items).toHaveLength(2);

    // Floor filter in Egyptian Arabic ("التالت" -> 3rd floor)
    const floor3: any = await queryHospitalData(fakeApp, 'vacant_rooms', null, 'الدور التالت');
    expect(floor3.floorFilter).toBe('Floor 3');
    expect(floor3.total).toBe(1);
    expect(floor3.byCategory.Single).toEqual(['305']);
  });
});
