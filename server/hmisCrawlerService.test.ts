import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildDatePickerView,
  buildDoctorCallConfirmView,
  buildDoctorCallGroupView,
  buildDoctorCallPatientListView,
  buildDoctorCallRecentView,
  buildEpisodePickerView,
  buildHmisPdfButtonMarkup,
  buildNurseDischargeBatchConfirmView,
  buildNurseDischargeCaseView,
  buildNurseDischargeConfirmView,
  buildNurseDischargeListView,
  buildPatientPickerView,
  buildPreviewView,
  defaultSelectedTypesFromCounts,
  extractHmisCommandQuery,
  formatInvoiceModeLabel,
  getAllowedDischargeActions,
  HMIS_PDF_CALLBACK_DATA,
  nextInvoiceMode,
  normalizeHmisDigits,
  parseHmisCommandInput,
  parseHmisDateInput,
  pruneHmisJobs,
  totalInventoryCount,
  type HmisCrawlerSession,
  type HmisNurseDischargeCase,
} from './services/hmisCrawlerService';
import { TelegramBotService, type TelegramUpdate } from './services/telegramBotService';
import { buildAdminInlineKeyboard, buildPatient360InlineKeyboard } from './services/telegramCommandCenter';
import {
  buildPhysicianConsultConfirmView,
  buildPhysicianConsultSpecialtyView,
  buildPhysicianDischargeConfirmView,
  buildPhysicianDischargeReasonView,
  buildPhysicianNoteConfirmView,
  buildPhysicianPatientHubView,
  buildPhysicianSectionView,
  buildPhysicianPatientListView,
  sortDischargeReasonsWithPriority,
} from './services/hmisPhysicianPortalService';
import {
  buildInvoiceActionConfirmView,
  buildInvoiceBatchConfirmView,
  buildInvoiceHubView,
  buildInvoiceListView,
  buildInvoiceModePickerView,
  buildInvoiceNoteConfirmView,
} from './services/hmisPatientInvoiceService';

describe('hmisCrawlerService helpers', () => {
  it('parses /hmis command queries and normalizes Arabic-Indic digits & dates', () => {
    expect(extractHmisCommandQuery('/hmis')).toBe('');
    expect(extractHmisCommandQuery('/hmis 31550')).toBe('31550');
    expect(extractHmisCommandQuery('/hmis@EliteBot احمد محمد')).toBe('احمد محمد');
    expect(extractHmisCommandQuery('/summary')).toBeNull();

    expect(normalizeHmisDigits('٣١٥٥٠')).toBe('31550');
    expect(parseHmisDateInput('2026-12-21')).toBe('2026-12-21');
    expect(parseHmisDateInput('21/12/2026')).toBe('2026-12-21');
    expect(parseHmisDateInput('٢١/١٢/٢٠٢٦')).toBe('2026-12-21');
    expect(parseHmisDateInput('not-a-date')).toBeNull();
  });

  it('parses one-shot /hmis shortcuts and invoice style overrides', () => {
    expect(parseHmisCommandInput('31550')).toEqual({
      query: '31550',
      invoiceMode: 'detailed_date',
    });
    expect(parseHmisCommandInput('احمد محمد')).toEqual({
      query: 'احمد محمد',
      invoiceMode: 'detailed_date',
    });
    expect(parseHmisCommandInput('31550 inv')).toEqual({
      query: '31550',
      quickCategories: ['invoice_inpatient', 'invoice_er'],
      invoiceMode: 'detailed_date',
    });
    expect(parseHmisCommandInput('31550 inv sum')).toEqual({
      query: '31550',
      quickCategories: ['invoice_inpatient', 'invoice_er'],
      invoiceMode: 'summarized',
    });
    expect(parseHmisCommandInput('احمد علي lab')).toEqual({
      query: 'احمد علي',
      quickCategories: ['lab'],
      invoiceMode: 'detailed_date',
    });
    expect(parseHmisCommandInput('31550 all')).toEqual({
      query: '31550',
      quickCategories: ['radiology', 'lab', 'medical_reports', 'invoice_inpatient', 'invoice_er'],
      invoiceMode: 'detailed_date',
    });
  });

  it('builds preview-first keyboards with counts and category defaults', () => {
    const counts = {
      radiology: 2,
      lab: 5,
      medical_reports: 1,
      invoice_inpatient: 1,
      invoice_er: 0,
    };
    expect(totalInventoryCount(counts)).toBe(9);
    expect(defaultSelectedTypesFromCounts(counts)).toEqual([
      'radiology',
      'lab',
      'medical_reports',
      'invoice_inpatient',
    ]);

    const session: HmisCrawlerSession = {
      sessionId: 's_1234',
      chatId: '999',
      step: 'preview',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      selectedPatient: { patientGuid: 'p1', name: 'Ahmed Ali', mrn: '0000031550' },
      episodes: [
        { visitGuid: 'v1', conditionGuid: 'c1', date: '2026-12-20', type: 'Inpatient', clinic: 'ICU' },
      ],
      selectedEpisodeIdx: 'all',
      inventoryCounts: counts,
      inventoryDateRange: { from: '2026-12-20', to: '2026-12-21' },
      selectedTypes: ['radiology', 'lab'],
      dateMode: 'all',
    };

    const preview = buildPreviewView(session);
    expect(preview.text).toContain('Rad 2');
    expect(preview.text).toContain('Lab 5');
    expect(preview.text).toContain('IP Inv 1');
    const flatCallbacks = preview.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(flatCallbacks).toContain('cc:hmis_fa:s_1234');
    expect(flatCallbacks).toContain('cc:hmis_t:s_1234:radiology');
    expect(flatCallbacks).toContain('cc:hmis_im:s_1234');
    expect(flatCallbacks).toContain('cc:hmis_dm:s_1234');
    expect(flatCallbacks).toContain('cc:hmis_go:s_1234');
    expect(preview.text).toContain('Company Detailed Date');
    expect(formatInvoiceModeLabel('detailed_date')).toBe('Company Detailed Date');
    expect(formatInvoiceModeLabel('summarized')).toBe('Summarized');
    expect(formatInvoiceModeLabel('both')).toBe('Detailed + Summarized');
    expect(nextInvoiceMode('detailed_date')).toBe('summarized');
    expect(nextInvoiceMode('summarized')).toBe('both');
    expect(nextInvoiceMode('both')).toBe('detailed_date');

    const p360Kb = buildPatient360InlineKeyboard('Ahmed Ali', false, true, '0000031550');
    const p360Callbacks = p360Kb.inline_keyboard.flat().map((b) => b.callback_data);
    expect(p360Callbacks).toContain('cc:hmis_q:0000031550');
    for (const cb of p360Callbacks) {
      expect(Buffer.byteLength(cb, 'utf8')).toBeLessThanOrEqual(64);
    }

    const dateView = buildDatePickerView(session);
    expect(dateView.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data)).toContain(
      'cc:hmis_d:s_1234:last_7d'
    );

    const patientView = buildPatientPickerView({
      ...session,
      query: 'Ahmed',
      patients: [{ patientGuid: 'p1', name: 'Ahmed Ali', mrn: '0000031550' }],
    });
    expect(patientView.replyMarkup.inline_keyboard[0][0].callback_data).toBe('cc:hmis_p:s_1234:0');

    const epView = buildEpisodePickerView(session);
    expect(epView.replyMarkup.inline_keyboard[0][0].callback_data).toBe('cc:hmis_e:s_1234:all');
    expect(buildHmisPdfButtonMarkup().inline_keyboard[0][0].callback_data).toBe(HMIS_PDF_CALLBACK_DATA);
  });

  it('prunes expired jobs from queue', () => {
    const now = Date.now();
    const kept = pruneHmisJobs(
      [
        { jobId: 'old', action: 'search', sessionId: 's1', chatId: '1', createdAt: new Date(now - 20 * 60_000).toISOString(), payload: {} },
        { jobId: 'new', action: 'search', sessionId: 's2', chatId: '1', createdAt: new Date(now - 60_000).toISOString(), payload: {} },
      ],
      now
    );
    expect(kept.map((j) => j.jobId)).toEqual(['new']);
  });

  it('builds Nurse Portal discharge list, case, and confirm views with valid callbacks <= 64 bytes', () => {
    const adminKb = buildAdminInlineKeyboard();
    const adminCallbacks = adminKb.inline_keyboard.flat().map((b) => b.callback_data);
    expect(adminCallbacks).toContain('cc:nd_open');

    const medCase: HmisNurseDischargeCase = {
      episodeGuid: 'ep-med',
      bedGuid: 'bed-1',
      patientGuid: 'pat-1',
      mrn: '31550',
      name: 'Ahmed Ali',
      bed: 'Bed 401',
      structure: 'Floor 4',
      admissionStatus: 'MedicalDischarge',
      hasDischargeRequest: false,
    };
    const finCaseNoReq: HmisNurseDischargeCase = {
      ...medCase,
      episodeGuid: 'ep-fin-1',
      bed: 'Bed 402',
      admissionStatus: 'FinancialDischarge',
      hasDischargeRequest: false,
    };
    const finCaseReq: HmisNurseDischargeCase = {
      ...finCaseNoReq,
      episodeGuid: 'ep-fin-2',
      bed: 'Bed 403',
      hasDischargeRequest: true,
    };

    expect(getAllowedDischargeActions(medCase)).toEqual(['cancel_medical']);
    expect(getAllowedDischargeActions(finCaseNoReq)).toEqual(['cancel_financial']);
    expect(getAllowedDischargeActions(finCaseReq)).toEqual(['physical_discharge', 'cancel_financial']);

    const session: HmisCrawlerSession = {
      sessionId: 'nd_abcd1234',
      chatId: '999',
      step: 'nd_list',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      selectedTypes: [],
      dateMode: 'all',
      nurseDischargeCases: [medCase, finCaseReq],
      selectedDischargeIdx: 1,
      pendingDischargeAction: 'physical_discharge',
    };

    const listView = buildNurseDischargeListView(session);
    const caseView = buildNurseDischargeCaseView(session);
    const confirmView = buildNurseDischargeConfirmView(session);

    expect(listView.text).toContain('Medical Discharge: 1');
    expect(listView.text).toContain('Financial Discharge: 1');
    expect(caseView.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data)).toContain(
      'cc:nd_a:nd_abcd1234:physical_discharge'
    );
    expect(confirmView.text).toContain('No patient SMS will be sent');
    for (const view of [listView, caseView, confirmView]) {
      for (const b of view.replyMarkup.inline_keyboard.flat()) {
        expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }
  });

  it('builds Doctor Call, Physician Portal, and Patient Invoices views with valid /admin buttons & callbacks <= 64 bytes', () => {
    const adminCallbacks = buildAdminInlineKeyboard().inline_keyboard.flat().map((b) => b.callback_data);
    expect(adminCallbacks).toContain('cc:nd_open');
    expect(adminCallbacks).toContain('cc:dc_open');
    expect(adminCallbacks).toContain('cc:pp_open');
    expect(adminCallbacks).toContain('cc:pi_open');

    const now = new Date().toISOString();
    const dcSession: HmisCrawlerSession = {
      sessionId: 'dc_12345678',
      chatId: '999',
      step: 'dc_list',
      createdAt: now,
      updatedAt: now,
      selectedTypes: [],
      dateMode: 'all',
      doctorCallPatients: [
        {
          episodeGuid: 'ep-1',
          bedGuid: 'bed-1',
          patientGuid: 'pat-1',
          floorStructureGuid: 'fs-1',
          mrn: '31550',
          name: 'Ahmed Ali',
          bed: 'Room 401',
          admittingPhysician: 'Dr. Mounir',
        },
      ],
      doctorCallGroups: [{ groupGuid: 'grp-1', name: 'الباطنه' }],
      selectedDoctorCallPatientIdx: 0,
      selectedDoctorCallGroupIdx: 0,
      doctorCallNote: 'Urgent BP check',
    };

    const ppSession: HmisCrawlerSession = {
      sessionId: 'pp_12345678',
      chatId: '999',
      step: 'pp_patient',
      createdAt: now,
      updatedAt: now,
      selectedTypes: [],
      dateMode: 'all',
      portalData: {
        patients: [{ patientGuid: 'pat-1', episodeGuid: 'ep-1', mrn: '31550', name: 'Ahmed Ali', bed: '401' }],
        selectedPatient: { patientGuid: 'pat-1', episodeGuid: 'ep-1', mrn: '31550', name: 'Ahmed Ali', bed: '401' },
        dischargeMode: 'insert',
        selectedDischargeReason: { id: 'r1', name: 'Improved' },
        pendingNote: 'Patient stable',
        selectedSpecialty: { id: 's1', name: 'Cardiology' },
        pendingConsultText: 'ECG review',
      },
    };

    const piSession: HmisCrawlerSession = {
      sessionId: 'pi_12345678',
      chatId: '999',
      step: 'pi_invoice',
      createdAt: now,
      updatedAt: now,
      selectedTypes: [],
      dateMode: 'all',
      portalData: {
        listMode: 'open',
        invoices: [{ invoiceGuid: 'inv-1', episodeGuid: 'ep-1', patientGuid: 'pat-1', invoiceNo: 'INV-100', mrn: '31550', patientName: 'Ahmed Ali', bed: '401', structure: 'Floor 4', status: 'Opened', totalAmount: 15000, remaining: 3000 }],
        selectedInvoice: { invoiceGuid: 'inv-1', episodeGuid: 'ep-1', patientGuid: 'pat-1', invoiceNo: 'INV-100', mrn: '31550', patientName: 'Ahmed Ali', bed: '401', structure: 'Floor 4', status: 'Opened', totalAmount: 15000, remaining: 3000 },
        pendingAction: 'full_recalc',
        pendingNote: 'Approved by duty manager',
      },
    };

    const allViews = [
      buildDoctorCallPatientListView(dcSession),
      buildDoctorCallGroupView(dcSession),
      buildDoctorCallConfirmView(dcSession),
      buildDoctorCallRecentView(dcSession.sessionId, []),
      buildPhysicianPatientListView(ppSession),
      buildPhysicianPatientHubView(ppSession),
      buildPhysicianDischargeConfirmView(ppSession),
      buildPhysicianNoteConfirmView(ppSession),
      buildPhysicianConsultConfirmView(ppSession),
      buildInvoiceModePickerView(piSession.sessionId),
      buildInvoiceListView(piSession),
      buildInvoiceHubView(piSession),
      buildInvoiceActionConfirmView(piSession),
      buildInvoiceNoteConfirmView(piSession),
    ];

    expect(buildInvoiceHubView(piSession).text).toContain('Bed: 401 (Floor 4)');
    expect(buildInvoiceListView(piSession).text).toContain('Open Invoices');

    // Verify ER badges across all 4 portals & Out badge on non-admitted open invoices
    const ndErSession: HmisCrawlerSession = {
      ...dcSession,
      sessionId: 'nd_er12345',
      nurseDischargeCases: [
        {
          episodeGuid: 'ep-er',
          bedGuid: 'bed-er',
          patientGuid: 'pat-er',
          mrn: '44001',
          name: 'ER Case',
          bed: 'Observation 1',
          structure: 'ER',
          isEr: true,
          admissionStatus: 'MedicalDischarge',
          hasDischargeRequest: false,
        },
      ],
      selectedDischargeIdx: 0,
    };
    expect(buildNurseDischargeListView(ndErSession).replyMarkup.inline_keyboard[0][0].text).toContain('ER ');
    expect(buildNurseDischargeCaseView(ndErSession).text).toContain('ER Observation 1');

    const dcErSession: HmisCrawlerSession = {
      ...dcSession,
      doctorCallPatients: [
        {
          ...dcSession.doctorCallPatients![0],
          bed: 'Obs 2',
          structure: 'Emergency',
          isEr: true,
        },
      ],
    };
    expect(buildDoctorCallPatientListView(dcErSession).replyMarkup.inline_keyboard[0][0].text).toContain('ER ');
    expect(buildDoctorCallGroupView(dcErSession).text).toContain('ER Obs 2');

    const ppErSession: HmisCrawlerSession = {
      ...ppSession,
      portalData: {
        ...ppSession.portalData,
        patients: [{ patientGuid: 'p-er', episodeGuid: 'e-er', mrn: '44002', name: 'ER Pt', bed: 'Obs 3', structure: 'ER', isEr: true }],
        selectedPatient: { patientGuid: 'p-er', episodeGuid: 'e-er', mrn: '44002', name: 'ER Pt', bed: 'Obs 3', structure: 'ER', isEr: true },
      },
    };
    expect(buildPhysicianPatientListView(ppErSession).replyMarkup.inline_keyboard[0][0].text).toContain('ER ');
    expect(buildPhysicianPatientHubView(ppErSession).text).toContain('ER Obs 3');

    const piMixedSession: HmisCrawlerSession = {
      ...piSession,
      portalData: {
        listMode: 'open',
        invoices: [
          { invoiceGuid: 'i1', episodeGuid: 'e1', patientGuid: 'p1', invoiceNo: '101', mrn: '1001', patientName: 'Admitted ER', bed: 'Obs 1', structure: 'ER', isAdmitted: true, isEr: true },
          { invoiceGuid: 'i2', episodeGuid: 'e2', patientGuid: 'p2', invoiceNo: '102', mrn: '1002', patientName: 'Admitted IP', bed: '401', structure: 'Floor 4', isAdmitted: true, isEr: false },
          { invoiceGuid: 'i3', episodeGuid: 'e3', patientGuid: 'p3', invoiceNo: '103', mrn: '1003', patientName: 'Discharged Out', bed: '', isAdmitted: false, isEr: false },
        ],
        selectedInvoice: { invoiceGuid: 'i3', episodeGuid: 'e3', patientGuid: 'p3', invoiceNo: '103', mrn: '1003', patientName: 'Discharged Out', bed: '', isAdmitted: false, isEr: false },
      },
    };
    const mixedList = buildInvoiceListView(piMixedSession);
    expect(mixedList.text).toContain('Admitted: 2 · Out: 1');
    expect(mixedList.replyMarkup.inline_keyboard[0][0].text).toContain('ER 🛏 Obs 1');
    expect(mixedList.replyMarkup.inline_keyboard[1][0].text).toContain('🛏 401');
    expect(mixedList.replyMarkup.inline_keyboard[2][0].text).toContain('Out #103');
    expect(buildInvoiceHubView(piMixedSession).text).toContain('Out (Not Admitted)');

    // Verify NormalDischarge pinned #1 + multi-page pagination & filtering across 62 reasons + specialties + invoices
    const raw62 = Array.from({ length: 61 }, (_, i) => ({ id: `Reason_${i + 1}`, name: `Alpha Reason ${String(i + 1).padStart(2, '0')}` }));
    raw62.push({ id: 'NormalDischarge', name: 'Normal Discharge' });
    const sorted62 = sortDischargeReasonsWithPriority(raw62);
    expect(sorted62[0].id).toBe('NormalDischarge');
    const ppReasonsSession: HmisCrawlerSession = {
      ...ppSession,
      portalData: {
        ...ppSession.portalData,
        dischargeReasons: sorted62,
        specialties: Array.from({ length: 30 }, (_, i) => ({ id: `sp_${i}`, name: i === 25 ? 'Cardiology' : `Specialty ${i}` })),
      },
    };
    const rPage0 = buildPhysicianDischargeReasonView(ppReasonsSession, 0);
    const rPage5 = buildPhysicianDischargeReasonView(ppReasonsSession, 5);
    expect(rPage0.text).toContain('Page 1/6');
    expect(rPage0.replyMarkup.inline_keyboard[0][0].text).toBe('Normal Discharge');
    expect(rPage0.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data)).toContain('cc:pp_dop:pp_12345678:1');
    expect(rPage5.text).toContain('Page 6/6');
    expect(rPage5.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data)).toContain('cc:pp_dop:pp_12345678:4');

    const rFiltered = buildPhysicianDischargeReasonView(
      { ...ppReasonsSession, portalData: { ...ppReasonsSession.portalData, reasonFilter: 'normal' } },
      0
    );
    expect(rFiltered.replyMarkup.inline_keyboard[0][0].callback_data).toBe('cc:pp_dor:pp_12345678:0');

    const sFiltered = buildPhysicianConsultSpecialtyView(
      { ...ppReasonsSession, portalData: { ...ppReasonsSession.portalData, specFilter: 'cardio' } },
      0
    );
    expect(sFiltered.replyMarkup.inline_keyboard[0][0].text).toBe('Cardiology');
    expect(sFiltered.replyMarkup.inline_keyboard[0][0].callback_data).toBe('cc:pp_cs:pp_12345678:25');

    for (const v of [rPage0, rPage5, rFiltered, sFiltered]) {
      for (const b of v.replyMarkup.inline_keyboard.flat()) {
        expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }

    // Verify Multi-Select Nurse Discharge UI & batch eligibility filtering
    const ndMultiSession: HmisCrawlerSession = {
      ...ndErSession,
      ndMultiMode: true,
      ndSelectedIndices: [0, 1],
      pendingDischargeAction: 'physical_discharge',
      nurseDischargeCases: [
        { ...ndErSession.nurseDischargeCases![0], admissionStatus: 'MedicalDischarge', hasDischargeRequest: false },
        { ...ndErSession.nurseDischargeCases![0], episodeGuid: 'ep-fin', bed: 'Room 402', structure: 'Floor 4', isEr: false, admissionStatus: 'FinancialDischarge', hasDischargeRequest: true },
      ],
    };
    const multiList = buildNurseDischargeListView(ndMultiSession, 0);
    const multiCbs = multiList.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(multiList.text).toContain('Multi-Select Mode (2 selected)');
    expect(multiCbs).toContain('cc:nd_tg:nd_er12345:0');
    expect(multiCbs).toContain('cc:nd_ba:nd_er12345:physical_discharge');
    expect(multiCbs).toContain('cc:nd_ba:nd_er12345:cancel_medical');
    expect(multiCbs).toContain('cc:nd_ba:nd_er12345:cancel_financial');
    const batchConfirm = buildNurseDischargeBatchConfirmView(ndMultiSession);
    expect(batchConfirm.text).toContain('Confirm Batch');
    expect(batchConfirm.text).toContain('(1 patient)');
    expect(batchConfirm.text).toContain('Room 402');
    for (const v of [multiList, batchConfirm]) {
      for (const b of v.replyMarkup.inline_keyboard.flat()) {
        expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }

    // Verify strict conditional Physician Portal discharge button rules
    const hubActive = buildPhysicianPatientHubView({
      ...ppSession,
      portalData: { ...ppSession.portalData, selectedPatient: { ...ppSession.portalData!.selectedPatient, admissionStatus: 'StartEpisode' } },
    });
    const activeCbs = hubActive.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(activeCbs).toContain('cc:pp_do:pp_12345678');
    expect(activeCbs).toContain('cc:pp_sec:pp_12345678:financial');
    expect(activeCbs).toContain('cc:pp_sec:pp_12345678:latest_note');
    expect(activeCbs).not.toContain('cc:pp_dc:pp_12345678');
    expect(activeCbs).not.toContain('cc:pp_df:pp_12345678');

    // Verify clickable Lab/Rad HTML order buttons in Orders section view
    const ordersView = buildPhysicianSectionView(
      'pp_12345678',
      ppSession.portalData!.selectedPatient,
      'orders',
      '🧪 Lab Orders (1):\n  1. CBC',
      [
        { kind: 'lab', orderGuid: 'lab-1', label: '1. Complete Blood Count (CBC)', date: '2026-12-28', hasReport: true },
        { kind: 'rad', orderGuid: 'rad-1', label: '1. CT Chest Without Contrast', date: '2026-12-27', hasReport: true },
      ]
    );
    const orderCbs = ordersView.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(orderCbs).toContain('cc:pp_oh:pp_12345678:0');
    expect(orderCbs).toContain('cc:pp_oh:pp_12345678:1');
    for (const b of ordersView.replyMarkup.inline_keyboard.flat()) {
      expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    }

    // Verify Patient Invoices Multi-Select + Select All (Open Invoices) + Batch Confirm
    const piMultiSession: HmisCrawlerSession = {
      ...piSession,
      portalData: {
        ...piSession.portalData,
        listMode: 'open',
        piMultiMode: true,
        piSelectedIndices: [0],
        pendingBatchAction: 'full_recalc',
      },
    };
    const piMultiList = buildInvoiceListView(piMultiSession, 0);
    const piMultiCbs = piMultiList.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(piMultiCbs).toContain('cc:pi_tg:pi_12345678:0');
    expect(piMultiCbs).toContain('cc:pi_sa:pi_12345678');
    expect(piMultiCbs).toContain('cc:pi_sp:pi_12345678:0');
    expect(piMultiCbs).toContain('cc:pi_cl:pi_12345678');
    expect(piMultiCbs).toContain('cc:pi_ba:pi_12345678:full_recalc');
    expect(piMultiCbs).toContain('cc:pi_ba:pi_12345678:partial_recalc');
    expect(piMultiCbs).toContain('cc:pi_ba:pi_12345678:close');
    expect(piMultiCbs).toContain('cc:pi_mm:pi_12345678');

    const piBatchConfirm = buildInvoiceBatchConfirmView(piMultiSession);
    const piBatchCbs = piBatchConfirm.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(piBatchCbs).toContain('cc:pi_bgo:pi_12345678:full_recalc');
    expect(piBatchConfirm.text).toContain('Confirm Batch');
    for (const v of [piMultiList, piBatchConfirm]) {
      for (const b of v.replyMarkup.inline_keyboard.flat()) {
        expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }

    const hubMed = buildPhysicianPatientHubView({
      ...ppSession,
      portalData: { ...ppSession.portalData, selectedPatient: { ...ppSession.portalData!.selectedPatient, admissionStatus: 'MedicalDischarge' } },
    });
    const medCbs = hubMed.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(medCbs).toContain('cc:pp_dc:pp_12345678');
    expect(medCbs).not.toContain('cc:pp_do:pp_12345678');
    expect(medCbs).not.toContain('cc:pp_df:pp_12345678');

    const hubFin = buildPhysicianPatientHubView({
      ...ppSession,
      portalData: { ...ppSession.portalData, selectedPatient: { ...ppSession.portalData!.selectedPatient, admissionStatus: 'FinancialDischarge' } },
    });
    const finCbs = hubFin.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(finCbs).toContain('cc:pp_df:pp_12345678');
    expect(finCbs).not.toContain('cc:pp_do:pp_12345678');
    expect(finCbs).not.toContain('cc:pp_dc:pp_12345678');

    for (const view of allViews) {
      expect(view.text.length).toBeGreaterThan(10);
      for (const b of view.replyMarkup.inline_keyboard.flat()) {
        expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }
  });
});

describe('TelegramBotService Free-tier speed guards', () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      })
    );
  });

  afterEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = originalToken;
    vi.unstubAllGlobals();
  });

  it('deduplicates retried update_id and checks menu buttons before pending HMIS session reads', async () => {
    const bot = new TelegramBotService();
    const onMenuAction = vi.fn().mockResolvedValue({ replyText: 'Summary OK' });
    const onHmisPendingReply = vi.fn().mockResolvedValue(null);
    const handlers = {
      onRefined: vi.fn(),
      onDuty: vi.fn(),
      onWhatsapp: vi.fn(),
      onImage: vi.fn(),
      onMenuAction,
      onHmisPendingReply,
    };

    const upd: TelegramUpdate = {
      update_id: 9001,
      message: { message_id: 50, chat: { id: 42, type: 'private' }, text: 'Summary' },
    };
    const r1 = await bot.handleUpdate(upd, handlers);
    expect(r1).toEqual({ handled: true, command: 'summary' });
    expect(onMenuAction).toHaveBeenCalledTimes(1);
    expect(onHmisPendingReply).not.toHaveBeenCalled();

    const r2 = await bot.handleUpdate(upd, handlers);
    expect(r2).toEqual({ handled: true, command: 'duplicate' });
    expect(onMenuAction).toHaveBeenCalledTimes(1);
  });
});

describe('TelegramBotService /hmis and document callback context', () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      })
    );
  });

  afterEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = originalToken;
    vi.unstubAllGlobals();
  });

  it('routes /hmis before AI router and passes document file_id on callback', async () => {
    const bot = new TelegramBotService();
    const onHmisCommand = vi.fn().mockResolvedValue({ replyText: 'Searching HMIS...' });
    const onCallbackQuery = vi.fn().mockResolvedValue({ callbackToast: 'PDF ready!' });
    const onNaturalLanguage = vi.fn();

    const baseHandlers = {
      onRefined: vi.fn(),
      onDuty: vi.fn(),
      onWhatsapp: vi.fn(),
      onImage: vi.fn(),
      onHmisCommand,
      onCallbackQuery,
      onNaturalLanguage,
    };

    const cmdUpdate: TelegramUpdate = {
      update_id: 1,
      message: {
        message_id: 10,
        chat: { id: 42, type: 'private' },
        text: '/hmis 31550',
      },
    };
    const res1 = await bot.handleUpdate(cmdUpdate, baseHandlers);
    expect(res1).toEqual({ handled: true, command: 'hmis' });
    expect(onHmisCommand).toHaveBeenCalledWith(42, '31550', true);
    expect(onNaturalLanguage).not.toHaveBeenCalled();

    const cbUpdate: TelegramUpdate = {
      update_id: 2,
      callback_query: {
        id: 'cq-1',
        from: { id: 42 },
        data: HMIS_PDF_CALLBACK_DATA,
        message: {
          message_id: 11,
          chat: { id: 42, type: 'private' },
          document: { file_id: 'DOC_FILE_123', file_name: 'Lab_Orders_Ahmed_31550.html', mime_type: 'text/html' },
        },
      },
    };
    const res2 = await bot.handleUpdate(cbUpdate, baseHandlers);
    expect(res2.handled).toBe(true);
    expect(onCallbackQuery).toHaveBeenCalledWith(
      42,
      HMIS_PDF_CALLBACK_DATA,
      true,
      expect.objectContaining({
        messageId: 11,
        document: expect.objectContaining({
          file_id: 'DOC_FILE_123',
          file_name: 'Lab_Orders_Ahmed_31550.html',
        }),
      })
    );
  });
});
