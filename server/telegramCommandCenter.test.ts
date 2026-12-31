import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  buildMainReplyKeyboard,
  buildAutoVipAlertKeyboard,
  buildReportsInlineKeyboard,
  buildSheetCategoryItemsKeyboard,
  buildSheetFormatPickerKeyboard,
  extractDirectPatient360Query,
  formatPatient360Card,
  formatShiftHandoverBrief,
  formatUnitsSectionBrief,
  getTelegramOwnerChatIds,
  isInCairoQuietHours,
  isTelegramOwner,
  matchZeroTokenMenuAction,
  renderKpiDashboardPng,
  SHEET_BROWSER_ITEMS,
  SHEET_CATEGORIES,
  shouldSendHealthAlert,
  checkHealthAlertRecovery,
  resetHealthAlertState,
} from './services/telegramCommandCenter';
import {
  fitTelegramPhotoDimensions,
  listWorkbookSheetNames,
  renderAllWorkbookWorksheetsToPngs,
  renderDrMounirOccupancyToJpeg,
  renderExcelWorksheetToSinglePng,
} from './services/telegramSheetImageRenderer';
import { TelegramBotService } from './services/telegramBotService';
import { TelegramAiRouter } from './services/telegramAiRouter';
import { lookupPatientAcrossApp } from './services/telegramDataBridge';

describe('Telegram Hospital Command Center', () => {
  const origToken = process.env.TELEGRAM_BOT_TOKEN;
  const origOwners = process.env.TELEGRAM_OWNER_CHAT_IDS;
  const origGemini = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    process.env.TELEGRAM_OWNER_CHAT_IDS = '111222, 333444';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    resetHealthAlertState();
  });

  afterEach(() => {
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origOwners === undefined) delete process.env.TELEGRAM_OWNER_CHAT_IDS;
    else process.env.TELEGRAM_OWNER_CHAT_IDS = origOwners;
    if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemini;
    vi.restoreAllMocks();
  });

  it('enforces two-tier owner access control and hides Admin button from non-owners', () => {
    expect(getTelegramOwnerChatIds()).toEqual(['111222', '333444']);
    expect(isTelegramOwner(111222)).toBe(true);
    expect(isTelegramOwner(999999)).toBe(false);

    const ownerKb = buildMainReplyKeyboard(true);
    const staffKb = buildMainReplyKeyboard(false);
    expect(ownerKb.keyboard[1].map((b) => b.text)).toContain('Admin');
    expect(staffKb.keyboard[1].map((b) => b.text)).not.toContain('Admin');
  });

  it('matches all 0-token menu buttons & direct room/MRN Patient 360° queries', () => {
    expect(matchZeroTokenMenuAction('Summary')).toBe('summary');
    expect(matchZeroTokenMenuAction('VIPs')).toBe('vips');
    expect(matchZeroTokenMenuAction('Vacant')).toBe('vacant');
    expect(matchZeroTokenMenuAction('OR & Units')).toBe('or_units');
    expect(matchZeroTokenMenuAction('Reports')).toBe('reports');
    expect(matchZeroTokenMenuAction('Admin')).toBe('admin');
    expect(matchZeroTokenMenuAction('/handover')).toBe('handover');
    expect(matchZeroTokenMenuAction('/myid')).toBe('myid');

    expect(extractDirectPatient360Query('402')).toBe('402');
    expect(extractDirectPatient360Query('402 A')).toBe('402 A');
    expect(extractDirectPatient360Query('غرفة ٤٠٢')).toBe('402');
    expect(extractDirectPatient360Query('ICU VIP 1')).toBe('ICU VIP 1');
    expect(extractDirectPatient360Query('215584')).toBe('215584');
    expect(extractDirectPatient360Query('how many patients in ICU?')).toBeNull();
  });

  it('formats Patient 360° card with VIP badge, ALOS outlier flag, SBAR, OR, and debts', () => {
    const card = formatPatient360Card(
      {
        isVip: true,
        occupancy: [
          {
            name: 'عبدالله محمد السعيد عبدالله',
            room: 'ICU Bed 1',
            mrn: '215584',
            physician: 'Dr. Mohamed Abdelaleem',
            specialty: 'Cardiology',
            contractor: 'Cash',
            admissionDate: '2026-12-03',
          },
        ],
        los: [{ los: 8, alos: 5 }],
        medicalPlans: [{ plan: 'Stable on IV antibiotics, repeat echo tomorrow' }],
        cashDebts: [{ remaining: 42500 }],
        orSchedule: [{ operation: 'Cath', orRoom: 'Cath 1', startTime: '10:00', status: 'Scheduled' }],
      },
      '215584'
    );

    expect(card.isVip).toBe(true);
    expect(card.text).toContain('Patient 360 [VIP]');
    expect(card.text).toContain('عبدالله محمد السعيد عبدالله');
    expect(card.text).toContain('EXCEEDING ALOS');
    expect(card.text).toContain('Stable on IV antibiotics');
    expect(card.text).toContain('42500');
  });

  it('formats Duty Manager Shift Handover brief & Units sections cleanly', () => {
    const brief = formatShiftHandoverBrief({
      summary: {
        counts: {
          admittedInpatientsCount: 49,
          todayAdmissions: 6,
          todayDischarges: 4,
          transfers: 2,
          dialysisSessions: 5,
          cashDebtCases: 12,
          totalPositiveCashDebt: 185000,
        },
        bySpecialty: { Cardiology: 12, 'Internal Medicine': 10 },
      },
      vips: { items: [{ name: 'احمد سالم عبدالحليم متولي', room: 'ICU Bed 7' }] },
      vacant: { totalVacant: 19 },
      orSchedule: { totalCases: 9, items: [] },
      exceedingAlos: { total: 1, items: [{ name: 'Test Patient', room: '402', los: 9, alos: 5 }] },
      cashDebts: { items: [] },
      cairoTimeLabel: '2026-12-12 09:00',
    });

    expect(brief).toContain('Admitted Inpatients: 49');
    expect(brief).toContain('Vacant Rooms: 19');
    expect(brief).toContain('احمد سالم عبدالحليم متولي');
    expect(brief).toContain('185,000 EGP');

    const opdBrief = formatUnitsSectionBrief('opd', {
      total: 1,
      items: [{ clinicName: 'Cardiology OPD', doctorName: 'Dr. Sherif', status: 'Open' }],
    });
    expect(opdBrief).toContain('OPD Clinics (1 sessions)');
    expect(opdBrief).toContain('Cardiology OPD');
  });

  it('renders a valid PNG KPI Dashboard Card via sharp (0 new dependencies)', async () => {
    const png = await renderKpiDashboardPng({
      title: 'Morning Executive Briefing',
      cairoTimeLabel: '2026-12-12 09:00',
      admitted: 49,
      vacant: 19,
      vips: 8,
      orCases: 9,
      admissions: 6,
      discharges: 4,
      transfers: 2,
      dialysis: 5,
      topSpecialties: [
        ['Cardiology', 12],
        ['Internal Medicine', 10],
      ],
    });
    expect(png).not.toBeNull();
    // PNG magic bytes: 89 50 4E 47
    expect(png![0]).toBe(0x89);
    expect(png![1]).toBe(0x50);
    expect(png![2]).toBe(0x4e);
    expect(png![3]).toBe(0x47);
  });

  it('respects 12 AM - 7 AM Cairo quiet hours, 1h cooldown, and auto-recovery on health alerts', () => {
    // 03:00 Africa/Cairo = 01:00 UTC -> quiet hours
    const nightCairo = new Date('2026-12-12T01:00:00Z');
    expect(isInCairoQuietHours(nightCairo)).toBe(true);
    expect(shouldSendHealthAlert('sync_runners_offline', nightCairo)).toBe(false);

    // 10:00 Africa/Cairo = 08:00 UTC -> active hours
    const dayCairo = new Date('2026-12-12T08:00:00Z');
    expect(isInCairoQuietHours(dayCairo)).toBe(false);
    expect(shouldSendHealthAlert('sync_runners_offline', dayCairo)).toBe(true);
    // Second check 10 minutes later is suppressed by 1h cooldown
    expect(
      shouldSendHealthAlert('sync_runners_offline', new Date('2026-12-12T08:10:00Z'))
    ).toBe(false);
    // Recovery triggers once then resets
    expect(checkHealthAlertRecovery('sync_runners_offline')).toBe(true);
    expect(checkHealthAlertRecovery('sync_runners_offline')).toBe(false);
  });

  it('keeps Auto-VIP callback_data safely under Telegram 64-byte UTF-8 limit even for long Arabic names', () => {
    const kb = buildAutoVipAlertKeyboard('عبدالخالق المرغنى عطيه عبدالنبى محمد ابراهيم');
    for (const row of kb.inline_keyboard) {
      for (const btn of row) {
        expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }
  });

  it('blocks non-owners from Admin & WhatsApp broadcasts while requiring Confirm for Owners', async () => {
    const sentPayloads: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.body && typeof init.body === 'string') {
        sentPayloads.push(JSON.parse(init.body));
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const bot = new TelegramBotService();
    const handlers: any = {
      onRefined: vi.fn(),
      onDuty: vi.fn(),
      onWhatsapp: vi.fn(),
      onImage: vi.fn(),
      onMenuAction: vi.fn(),
      onCallbackQuery: vi.fn(async (_c, data, isOwner) => ({
        replyText: isOwner ? `Executed ${data}` : 'Owner only',
        callbackToast: 'OK',
      })),
    };

    // Non-owner tries "whatsapp" -> denied
    const r1 = await bot.handleUpdate(
      { update_id: 1, message: { message_id: 10, chat: { id: 999999 }, text: 'whatsapp' } },
      handlers
    );
    expect(r1.command).toBe('whatsapp_denied');
    expect(handlers.onWhatsapp).not.toHaveBeenCalled();

    // Owner tries "whatsapp" -> gets inline Confirm button instead of immediate broadcast
    const r2 = await bot.handleUpdate(
      { update_id: 2, message: { message_id: 11, chat: { id: 111222 }, text: 'whatsapp' } },
      handlers
    );
    expect(r2.command).toBe('whatsapp_confirm');
    expect(handlers.onWhatsapp).not.toHaveBeenCalled();
    const confirmMsg = sentPayloads.find((p) => String(p.text || '').includes('Confirm sending'));
    expect(confirmMsg?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data).toBe(
      'cc:wa_go:combined_excel'
    );

    // Owner taps inline callback button
    const r3 = await bot.handleUpdate(
      {
        update_id: 3,
        callback_query: {
          id: 'cq-1',
          from: { id: 111222 },
          message: { message_id: 12, chat: { id: 111222 } },
          data: 'cc:sync:run-now',
        },
      },
      handlers
    );
    expect(r3.handled).toBe(true);
    expect(handlers.onCallbackQuery).toHaveBeenCalledWith(111222, 'cc:sync:run-now', true, {
      messageId: 12,
      document: undefined,
    });
  });

  it('processes voice notes & photos natively via Gemini inlineData with hospital tools', async () => {
    const router = new TelegramAiRouter();
    const executors: any = {
      getHospitalData: vi.fn(async () => ({ admittedInpatientsCount: 49 })),
      lookupPatient: vi.fn(async () => ({ occupancy: [{ name: 'أحمد سالم', room: 'ICU Bed 7' }] })),
      getSystemHealth: vi.fn(),
      downloadReport: vi.fn(),
      sendWhatsAppReport: vi.fn(),
      getGatewayPingStatus: vi.fn(),
    };

    const fakeFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'سمعت الفويس: حالياً فيه 49 حالة محجوزة.' }],
              },
            },
          ],
        }),
    });

    const res = await router.chatMultimodal(
      111222,
      {
        kind: 'voice',
        mimeType: 'audio/ogg',
        base64Data: Buffer.from('fake-ogg').toString('base64'),
      },
      executors,
      fakeFetch as any
    );

    expect(res.provider).toBe('gemini');
    expect(res.replyText).toContain('49');
    const reqBody = JSON.parse(fakeFetch.mock.calls[0][1].body);
    expect(reqBody.contents[0].parts[0].inlineData.mimeType).toBe('audio/ogg');
  });

  it('matches "ICU 1" to "ICU Bed 1" (without colliding with "ICU Bed 10") and formats Patient 360° from inpatientDetails', async () => {
    const fakeApp: any = (req: any, res: any) => {
      const path = String(req.url || '');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      if (path.startsWith('/api/occupancy/data')) {
        return res.end(
          JSON.stringify({
            losData: [
              { room: 'ICU Bed 1', mrn: '215584', name: 'عبدالله محمد السعيد عبدالله', physician: 'Dr. A', specialty: 'ICU', los: 4, alos: 3 },
              { room: 'ICU Bed 10', mrn: '215599', name: 'مديحه محمد صلاح حسن ابو باشا', physician: 'Dr. B', specialty: 'ICU', los: 2, alos: 3 },
            ],
            rows: [],
          })
        );
      }
      return res.end(JSON.stringify({}));
    };

    const lookup = await lookupPatientAcrossApp(fakeApp, 'ICU 1');
    expect(lookup.inpatientDetails).toHaveLength(1);
    expect(lookup.inpatientDetails[0].room).toBe('ICU Bed 1');

    const card = formatPatient360Card(lookup, 'ICU 1');
    expect(card.text).toContain('عبدالله محمد السعيد عبدالله');
    expect(card.text).toContain('ICU Bed 1');
    expect(card.text).not.toContain('مديحه');
  });

  it('builds 5-category Sheet Browser covering all 38 sheets within Telegram 64-byte callback_data limit', () => {
    expect(matchZeroTokenMenuAction('Sheets & Reports')).toBe('reports');
    expect(SHEET_BROWSER_ITEMS.length).toBe(38);

    const rootKb = buildReportsInlineKeyboard();
    expect(rootKb.inline_keyboard.length).toBeGreaterThanOrEqual(5);
    const rootCallbacks = rootKb.inline_keyboard.flat().map((b) => b.callback_data);
    expect(rootCallbacks).toContain('cc:sitem:dr_mounir_occupancy');

    const occKb = buildSheetCategoryItemsKeyboard('occupancy');
    const occCallbacks = occKb.inline_keyboard.flat().map((b) => b.callback_data);
    expect(occCallbacks).toContain('cc:sitem:dr_mounir_occupancy');

    for (const cat of SHEET_CATEGORIES) {
      const catKb = buildSheetCategoryItemsKeyboard(cat.key);
      for (const row of catKb.inline_keyboard) {
        for (const btn of row) {
          expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
        }
      }
    }

    for (const item of SHEET_BROWSER_ITEMS) {
      const picker = buildSheetFormatPickerKeyboard(item.id, item.category, [
        { index: 0, name: 'Occupancy' },
        { index: 1, name: 'Admissions' },
      ]);
      for (const row of picker.inline_keyboard) {
        for (const btn of row) {
          expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
        }
      }
    }
  });

  it('renders any Excel sheet or individual sub-sheet (Arabic + English) into WhatsApp-style JPEG', async () => {
    const wb = new ExcelJS.Workbook();
    const ws1 = wb.addWorksheet('Occupancy');
    ws1.addRow(['Room', 'MRN', 'Patient Name', 'LOS', 'VIP']);
    ws1.addRow(['ICU Bed 1', '215584', 'عبدالله محمد السعيد عبدالله', 4, 'VIP']);
    ws1.addRow(['Bed 402 A', '215600', 'فريد كريم محمد سميح', 1, '']);

    const ws2 = wb.addWorksheet('Discharges');
    ws2.addRow(['Room', 'Patient Name', 'Status']);
    ws2.addRow(['Bed 305', 'أحمد سالم عبدالحليم', 'Discharged']);

    const excelBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const sheets = await listWorkbookSheetNames(excelBuf);
    expect(sheets.map((s) => s.name)).toEqual(['Occupancy', 'Discharges']);

    // Render single sub-sheet #1 ("Discharges") -> JPEG q=92 matching WhatsApp cron aesthetic
    const subImg = await renderExcelWorksheetToSinglePng(excelBuf, {
      sheetIndex: 1,
      title: 'Refined Combined',
      dateLabel: '2026-12-14',
    });
    expect(subImg).not.toBeNull();
    expect(subImg!.sheetName).toBe('Discharges');
    expect(subImg!.fileName).toBe('Discharges.jpg');
    expect(subImg!.buffer[0]).toBe(0xff);
    expect(subImg!.buffer[1]).toBe(0xd8);
    expect(subImg!.buffer[2]).toBe(0xff);

    // Ensure Telegram dimension guard returns valid JPEG
    const fitted = await fitTelegramPhotoDimensions(subImg!.buffer);
    expect(fitted[0]).toBe(0xff);
    expect(fitted[1]).toBe(0xd8);

    // Render all tabs in Combined workbook
    const allImgs = await renderAllWorkbookWorksheetsToPngs(excelBuf, 'Refined Combined', '2026-12-14');
    expect(allImgs).toHaveLength(2);
    expect(allImgs[0].sheetName).toBe('Occupancy');
    expect(allImgs[1].sheetName).toBe('Discharges');
  });

  it('renders Dr. Mounir Occupancy sheet to a faithful Excel-styled JPEG', async () => {
    const sampleOccupancyRows = [
      ['Title'],
      ['Subtitle'],
      ['Bed', 'Patient', 'Physician', 'Contractor', 'Admission Date'],
      ['ICU VIP 1', 'احمد محمد علي', 'Dr. X', 'Cash', '15-12-2026 08:00'],
      ['Room 305', 'فاطمة حسن ابراهيم', 'Dr. Samir', 'Axa Insurance', '16-12-2026 10:30'],
      ['Room 402', 'محمود سعيد', 'Dr. Karim', 'MetLife', '17-12-2026'],
    ];

    const img = await renderDrMounirOccupancyToJpeg(sampleOccupancyRows, '2026-12-31');
    expect(img).not.toBeNull();
    expect(img!.rowCount).toBe(3);
    expect(img!.fileName).toBe('Dr_Mounir_Occupancy_2026-12-31.jpg');
    expect(img!.caption).toContain('Dr. Mounir Occupancy (الاشغال)');
    expect(img!.caption).toContain('Patients: 3');
    // JPEG magic bytes
    expect(img!.buffer[0]).toBe(0xff);
    expect(img!.buffer[1]).toBe(0xd8);
    expect(img!.buffer[2]).toBe(0xff);

    // Empty rows return null cleanly
    const emptyImg = await renderDrMounirOccupancyToJpeg([['Title'], ['Sub'], ['Bed', 'Patient']], '2026-12-31');
    expect(emptyImg).toBeNull();
  });
});
