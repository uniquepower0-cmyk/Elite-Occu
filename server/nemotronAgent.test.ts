import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import {
  NemotronAgentService,
  stripThinkTags,
  splitTelegramMessage,
  DEFAULT_NEMOTRON_MODEL,
  type NemotronToolExecutors,
} from './services/nemotronAgentService';
import {
  invokeExpressGet,
  fetchReportBufferById,
  fetchGatewayPingStatus,
  queryHospitalData,
  lookupPatientAcrossApp,
  getFullSystemHealth,
  REPORT_CATALOG,
} from './services/telegramDataBridge';

describe('Nemotron helper utilities', () => {
  it('strips <think> reasoning tags cleanly', () => {
    expect(stripThinkTags('<think>internal reasoning\nstep 2</think>\nThere are 42 active patients.')).toBe(
      'There are 42 active patients.'
    );
  });

  it('splits long Telegram replies under maxLen on newline/word boundaries', () => {
    const longText = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: Hospital status ok`).join('\n');
    const chunks = splitTelegramMessage(longText, 500);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
    }
  });
});

describe('NemotronAgentService tool-calling & fallback', () => {
  const originalKey = process.env.NVIDIA_API_KEY;
  const originalModel = process.env.NEMOTRON_MODEL;
  let agent: NemotronAgentService;
  let executors: NemotronToolExecutors;

  beforeEach(() => {
    process.env.NVIDIA_API_KEY = 'nvapi-test-key';
    delete process.env.NEMOTRON_MODEL;
    agent = new NemotronAgentService();
    executors = {
      getHospitalData: vi.fn().mockResolvedValue({
        section: 'summary',
        counts: { activePatients: 64, todayAdmissions: 12, dialysisSessions: 8 },
      }),
      downloadReport: vi.fn().mockResolvedValue({
        buffer: Buffer.from('excel-bytes'),
        fileName: 'Vacant_Rooms_By_Category.xlsx',
        label: 'Empty Rooms by Category',
      }),
      getGatewayPingStatus: vi.fn().mockResolvedValue({
        activeTarget: 'primary',
        primary: { alive: true, latencyMs: 145 },
        mirror: { alive: true, latencyMs: 210 },
      }),
      sendWhatsAppReport: vi.fn().mockResolvedValue({ success: true, sentCount: 5 }),
    };
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.NEMOTRON_MODEL;
    else process.env.NEMOTRON_MODEL = originalModel;
  });

  it('executes get_hospital_data tool call and returns clean final answer', async () => {
    const fakeFetch = vi
      .fn()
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
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'get_hospital_data',
                        arguments: JSON.stringify({ section: 'summary' }),
                      },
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
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '<think>checking numbers</think>\nThere are 64 active patients and 12 admissions today.',
                },
              },
            ],
          }),
      });

    const res = await agent.chat(1001, 'How many patients are in the hospital today?', executors, fakeFetch as any);
    expect(executors.getHospitalData).toHaveBeenCalledWith('summary', undefined, undefined);
    expect(res.replyText).toBe('There are 64 active patients and 12 admissions today.');
    expect(res.documents).toEqual([]);
    expect(res.modelUsed).toBe(DEFAULT_NEMOTRON_MODEL);
  });

  it('attaches downloadable Excel reports when download_report tool is invoked', async () => {
    const fakeFetch = vi
      .fn()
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
                      id: 'call_2',
                      type: 'function',
                      function: {
                        name: 'download_report',
                        arguments: JSON.stringify({ report_id: 'vacant_by_category' }),
                      },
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
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Here is the Empty Rooms by Category Excel sheet.',
                },
              },
            ],
          }),
      });

    const res = await agent.chat(1002, 'Send me the vacant rooms by category sheet', executors, fakeFetch as any);
    expect(executors.downloadReport).toHaveBeenCalledWith('vacant_by_category', undefined);
    expect(res.documents).toHaveLength(1);
    expect(res.documents[0].fileName).toBe('Vacant_Rooms_By_Category.xlsx');
    expect(res.replyText).toBe('Here is the Empty Rooms by Category Excel sheet.');
  });

  it('falls back to the next Nemotron model if the default model returns 404 on the API key', async () => {
    const fakeFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ error: { message: 'Model not found' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Primary and mirror are both online.',
                },
              },
            ],
          }),
      });

    const res = await agent.chat(1003, 'Hello', executors, fakeFetch as any);
    expect(res.replyText).toBe('Primary and mirror are both online.');
    expect(res.modelUsed).not.toBe(DEFAULT_NEMOTRON_MODEL);
  });

  it('verifies model availability via checkModelAvailability()', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
          { id: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
        ],
      }),
    });

    const check = await agent.checkModelAvailability(fakeFetch as any);
    expect(check.configured).toBe(true);
    expect(check.available).toBe(true);
    expect(check.requestedModel).toBe(DEFAULT_NEMOTRON_MODEL);
  });
});

describe('telegramDataBridge in-process Express dispatch & gateway ping', () => {
  it('invokes Express GET route in-process and extracts Content-Disposition filename', async () => {
    const testApp = express();
    testApp.get('/api/reports/vacant_by_category', (_req, res) => {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Vacant_Rooms_2026-11-29.xlsx"');
      res.send(Buffer.from('PK-test-xlsx'));
    });

    const res = await invokeExpressGet(testApp, '/api/reports/vacant_by_category');
    expect(res.statusCode).toBe(200);
    expect(res.buffer.toString('utf-8')).toBe('PK-test-xlsx');

    const report = await fetchReportBufferById(testApp, 'vacant_by_category');
    expect(report.fileName).toBe('Vacant_Rooms_2026-11-29.xlsx');
    expect(REPORT_CATALOG.length).toBeGreaterThanOrEqual(30);
  });

  it('fetches gateway ping status from Cloudflare Pages /api/check', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          activeTarget: 'primary',
          primary: { alive: true, latencyMs: 120 },
          mirror: { alive: true, latencyMs: 180 },
        }),
    });

    const status = await fetchGatewayPingStatus(true, fakeFetch as any);
    expect(status.activeTarget).toBe('primary');
    expect(fakeFetch.mock.calls[0][0]).toContain('/api/check?fresh=1');
  });

  it('returns parsed VIP cases, Cardiology occupancy enriched from losData, and historical OR cases even with generic search_query stopwords', async () => {
    const testApp = express();
    testApp.get('/api/vip-cases/formatted', (_req, res) => {
      res.json({
        text: '*Admitted VIP Cases as of 29/11/2026*\n\n1- عمر احمد موسي قاسم | ICU 4\n2- محمد درويش | 306',
      });
    });
    testApp.get('/api/history/or/detail', (req, res) => {
      res.json({
        date: String(req.query.date || '2026-11-28'),
        totalCases: 2,
        matched: 1,
        outpatients: 1,
        orList: [
          { serial: '1', patientName: 'Patient A', orRoom: 'OR - 5', realStatus: 'IN' },
          { serial: '2', patientName: 'Patient B', orRoom: 'OR - 2', realStatus: 'OUT' },
        ],
      });
    });
    testApp.get('/api/reports/refined-combined-preview', (_req, res) => {
      res.json({
        dateLabel: '2026-11-29',
        activePatients: [
          { room: 'CCU 1', name: 'Cardio Patient 1', mrn: '101', contractor: 'AXA' },
          { room: '305', name: 'Ortho Patient 2', mrn: '102', contractor: 'Cash' },
        ],
        entries: [],
        dialysis: [],
        discharged: [],
        debts: [],
        transfers: [],
      });
    });
    testApp.get('/api/occupancy/data', (_req, res) => {
      res.json({
        vipCount: 2,
        orListCount: 2,
        losData: [
          { room: 'CCU 1', mrn: '101', name: 'Cardio Patient 1', specialty: 'Cardiology', diagnosis: 'ACS', los: 3 },
          { room: '305', mrn: '102', name: 'Ortho Patient 2', specialty: 'Orthopedic Surgery', diagnosis: 'Fracture', los: 2 },
        ],
      });
    });

    const vipRes = await queryHospitalData(testApp, 'vip');
    expect(vipRes.total).toBe(2);
    expect(vipRes.items[0]).toEqual({ index: 1, name: 'عمر احمد موسي قاسم', room: 'ICU 4' });

    const orRes = await queryHospitalData(testApp, 'or_schedule', '2026-11-28', 'yesterday cases');
    expect(orRes.total).toBe(2);
    expect(orRes.totalCases).toBe(2);

    const cardioRes = await queryHospitalData(testApp, 'occupancy', null, 'Cardiology');
    expect(cardioRes.total).toBe(1);
    expect(cardioRes.items[0].name).toBe('Cardio Patient 1');
    expect(cardioRes.items[0].specialty).toBe('Cardiology');
    expect(cardioRes.bySpecialty).toEqual({ Cardiology: 1, 'Orthopedic Surgery': 1 });
  });

  it('covers full-app sections (medical_plans, exceeding_alos, vacant_rooms, cumulative, changelog), lookupPatientAcrossApp, and getFullSystemHealth', async () => {
    const testApp = express();
    testApp.get('/api/occupancy/data', (_req, res) => {
      res.json({
        vipCount: 1,
        orListCount: 1,
        rows: [[], [], [], ['ICU VIP 6', 'Shafiq', 'Dr. A', 'Khalda', '23-10-2026', '268359']],
        losData: [
          { room: 'ICU VIP 6', mrn: '268359', name: 'Shafiq', specialty: 'ICU', diagnosis: 'Pneumonia', los: 37, alos: 6, variance: 31 },
          { room: '305', mrn: '102', name: 'Ahmed', specialty: 'Cardiology', diagnosis: 'ACS', los: 2, alos: 4, variance: -2 },
        ],
        medicalPlans: [
          { room: 'ICU VIP 6', mrn: '268359', name: 'Shafiq', planText: 'S - Situation: Stable on HFNC', colAG: '29-11-2026' },
        ],
        debtRows: [{ name: 'Shafiq', remaining: 15000 }],
        insuredDebtRows: [{ name: 'Ahmed', remaining: 5000 }],
        companionStatus: [{ room: 'ICU VIP 6', name: 'Shafiq', companion: 'Son' }],
        overList: [{ patientName: 'Extra OR Case' }],
        transfers: [],
        orList: [],
        dischargedRows: [],
        pendingDischargePatientsText: 'Ahmed - 305',
      });
    });
    testApp.get('/api/vip-cases/formatted', (_req, res) => {
      res.json({ text: '*Admitted VIP Cases*\n\n1- Shafiq | ICU VIP 6' });
    });
    testApp.get('/api/occupancy/vacant-rooms', (_req, res) => {
      res.json({ totalVacant: 3, byCategory: { VIP: ['309'], Standard: ['301', '302'] } });
    });
    testApp.get('/api/occupancy/cumulative', (_req, res) => {
      res.json({ month: '2026-11', occupancyRatePct: 78.5, totalPatientDays: 1420 });
    });
    testApp.get('/api/occupancy/cumulative/history', (_req, res) => {
      res.json({ summaries: [{ month: '2026-10', occupancyRatePct: 74.0 }] });
    });
    testApp.get('/api/history/changelog', (_req, res) => {
      res.json({ date: '2026-11-29', count: 1, entries: [{ cairoTime: '02:00', type: 'sync', summary: 'Auto sync' }] });
    });
    testApp.get('/api/approvals/data', (_req, res) => res.json({ available: true, data: { items: [] } }));
    testApp.get('/api/procedures/data', (_req, res) => res.json({ cathlab: { items: [] }, endoscopy: { items: [] } }));
    testApp.get('/api/whatsapp/status', (_req, res) => res.json({ configured: true, authorized: true, stateInstance: 'authorized' }));
    testApp.get('/api/database/auto-sync-status', (_req, res) => res.json({ active: true, lastSync: '2026-11-29T01:00:00Z' }));
    testApp.get('/api/db-status', (_req, res) => res.json({ status: 'connected', provider: 'Supabase PostgreSQL', stateRowsCount: 12 }));
    testApp.get('/api/logins', (_req, res) => res.json([{ email: 'mohanad.md07@gmail.com', displayName: 'Dr. Mohanad', timestamp: '2026-11-29T01:00:00Z' }]));

    const plans = await queryHospitalData(testApp, 'medical_plans', null, 'ICU VIP 6');
    expect(plans.total).toBe(1);
    expect(plans.items[0].planText).toContain('HFNC');

    const alos = await queryHospitalData(testApp, 'exceeding_alos');
    expect(alos.total).toBe(1);
    expect(alos.items[0].name).toBe('Shafiq');

    const vacant = await queryHospitalData(testApp, 'vacant_rooms', null, 'VIP');
    expect(vacant.total).toBe(1);
    expect(vacant.byCategory).toEqual({ VIP: ['309'] });

    const mtd = await queryHospitalData(testApp, 'cumulative_occupancy');
    expect(mtd.monthToDate.occupancyRatePct).toBe(78.5);

    const cl = await queryHospitalData(testApp, 'changelog');
    expect(cl.total).toBe(1);

    const dossier = await lookupPatientAcrossApp(testApp, 'Shafiq');
    expect(dossier.isVipMatch).toBe(true);
    expect(dossier.medicalPlans).toHaveLength(1);
    expect(dossier.cashDebts).toHaveLength(1);
    expect(dossier.companions).toHaveLength(1);

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ activeTarget: 'mirror', primary: { alive: false }, mirror: { alive: true, latencyMs: 140 } }),
    });
    const health = await getFullSystemHealth(testApp, { includeGateway: true, includeLogins: true }, fakeFetch as any);
    expect(health.gateway.activeTarget).toBe('mirror');
    expect(health.whatsapp.authorized).toBe(true);
    expect(health.database.status).toBe('connected');
    expect(health.recentLogins).toHaveLength(1);
  });
});
