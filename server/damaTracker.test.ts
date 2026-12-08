import { describe, it, expect, vi } from 'vitest';
import ExcelJS from 'exceljs';
import {
  DEFAULT_DAMA_SOURCE_GROUP_ID,
  evaluateDamaDailyPurge,
  extractGreenApiMessageEnvelope,
  formatDamaCellLabel,
  formatDamaExcelHeaderTitle,
  formatDamaWhatsAppAlert,
  getDamaTargetGroups,
  matchDamaForPatient,
  parseDamaWhatsAppMessage,
} from './damaTracker.js';
import { addRefinedDamaSheet } from './damaExcelGenerator.js';

const USER_EXACT_SAMPLE = {
  type: 'incoming',
  idMessage: '3EB01E50E3E155BFF918E5',
  timestamp: 1796665624,
  typeMessage: 'textMessage',
  chatId: '120363274775960804@g.us',
  textMessage:
    'Type: Request\n\nCategory: Dama\n\nGroup: Dama Financial\n\nBy: Asmaa Khamis Abdelmoniam Abdelfatah Badwy\n\nDate: 12/7/2026, 7:42:03 PM\n\nLocation: Elite Ground ( G Floor ) - Elite\n\nSub.Location: ER\n\n\nPatient Barcode: 0000278085\nPatient Name: يحيى تامر محمد خليفه\nPhone -  01028187894\nAdmitting Phys: Reem Ashraf Moursy Farag\nBed: ER V-BED\n\n\nPhysician: ريم اشرف مرسي فرج (Emergency) [4013]',
  senderId: '201103700026@c.us',
  senderName: 'Elite Hospital',
  senderContactName: 'Elite Hospital',
  deletedMessageId: '',
  editedMessageId: '',
  isEdited: false,
  isDeleted: false,
  isRead: false,
};

describe('damaTracker', () => {
  it('parses the exact Green API chatHistory JSON template for Dama Financial', () => {
    const parsed = parseDamaWhatsAppMessage(USER_EXACT_SAMPLE, DEFAULT_DAMA_SOURCE_GROUP_ID);
    expect(parsed).not.toBeNull();
    expect(parsed!.idMessage).toBe('3EB01E50E3E155BFF918E5');
    expect(parsed!.patientName).toBe('يحيى تامر محمد خليفه');
    expect(parsed!.mrn).toBe('278085');
    expect(parsed!.rawBarcode).toBe('0000278085');
    expect(parsed!.damaType).toBe('Financial');
    expect(parsed!.cairoDate).toBe('2026-12-07');
    expect(parsed!.dateTimeDisplay).toBe('07/12/2026 07:42 PM');
    expect(parsed!.location).toContain('ER');
    expect(parsed!.location).toContain('ER V-BED');
    expect(parsed!.physician).toContain('ريم اشرف مرسي فرج');
    expect(parsed!.requestedBy).toBe('Asmaa Khamis Abdelmoniam Abdelfatah Badwy');
  });

  it('parses Green API webhook payload shape for Dama Personal in Inpatient', () => {
    const webhookPayload = {
      typeWebhook: 'incomingMessageReceived',
      idMessage: 'WEBHOOK_MSG_002',
      timestamp: 1796670000,
      senderData: {
        chatId: '120363274775960804@g.us',
        senderName: 'Elite Hospital',
      },
      messageData: {
        typeMessage: 'textMessage',
        textMessageData: {
          textMessage: [
            'Type: Request',
            'Category: Dama',
            'Group: Dama Personal',
            'By: Nurse Mona',
            'Date: 12/7/2026, 9:15:00 PM',
            'Location: 3rd Floor - Elite',
            'Sub.Location: Zone A',
            'Patient Barcode: 0000299111',
            'Patient Name: أحمد محمود حسن',
            'Admitting Phys: Dr. Karim',
            'Bed: 305',
          ].join('\n'),
        },
      },
    };

    const env = extractGreenApiMessageEnvelope(webhookPayload);
    expect(env?.chatId).toBe('120363274775960804@g.us');

    const parsed = parseDamaWhatsAppMessage(webhookPayload, DEFAULT_DAMA_SOURCE_GROUP_ID);
    expect(parsed).not.toBeNull();
    expect(parsed!.damaType).toBe('Personal');
    expect(parsed!.mrn).toBe('299111');
    expect(parsed!.rawBarcode).toBe('0000299111');
    expect(parsed!.patientName).toBe('أحمد محمود حسن');
    expect(parsed!.location).toContain('Zone A');
    expect(parsed!.location).toContain('305');
  });

  it('ignores messages from other chats, deleted messages, and non-DAMA categories', () => {
    expect(
      parseDamaWhatsAppMessage({ ...USER_EXACT_SAMPLE, chatId: 'other@g.us' }, DEFAULT_DAMA_SOURCE_GROUP_ID)
    ).toBeNull();

    expect(
      parseDamaWhatsAppMessage({ ...USER_EXACT_SAMPLE, isDeleted: true }, DEFAULT_DAMA_SOURCE_GROUP_ID)
    ).toBeNull();

    expect(
      parseDamaWhatsAppMessage(
        { ...USER_EXACT_SAMPLE, textMessage: USER_EXACT_SAMPLE.textMessage.replace('Category: Dama', 'Category: Transfer') },
        DEFAULT_DAMA_SOURCE_GROUP_ID
      )
    ).toBeNull();
  });

  it('strictly excludes the DAMA source group from outbound target groups to prevent echo loops', () => {
    const targets = getDamaTargetGroups({
      GREEN_API_DAMA_SOURCE_GROUP_ID: '120363274775960804@g.us',
      GREEN_API_DAMA_TARGET_GROUP_IDS: '120363274775960804@g.us, 120363999999999999@g.us',
    });
    expect(targets).toEqual(['120363999999999999@g.us']);
  });

  it('formats Template A WhatsApp alert cleanly', () => {
    const parsed = parseDamaWhatsAppMessage(USER_EXACT_SAMPLE, DEFAULT_DAMA_SOURCE_GROUP_ID)!;
    const msg = formatDamaWhatsAppAlert(parsed);
    expect(msg).toContain('*DAMA Case Alert — Financial*');
    expect(msg).toContain('يحيى تامر محمد خليفه');
    expect(msg).toContain('278085');
    expect(msg).toContain('Financial');
    expect(msg).toContain('07/12/2026 07:42 PM');
  });

  it('formats Excel SVG header text as DAMA Cases as of <Weekday>, <DD/MM/YYYY>', () => {
    expect(formatDamaExcelHeaderTitle('2026-12-07')).toBe('DAMA Cases as of Monday, 07/12/2026');
  });

  it('enforces the 11:59 PM Cairo daily purge guard', () => {
    expect(evaluateDamaDailyPurge('2026-12-07', { dateStr: '2026-12-07', hours: 23, minutes: 58 })).toEqual({
      shouldPurge: false,
      targetDate: '2026-12-07',
    });
    expect(evaluateDamaDailyPurge('2026-12-07', { dateStr: '2026-12-07', hours: 23, minutes: 59 })).toEqual({
      shouldPurge: true,
      targetDate: '2026-12-08',
    });
    expect(evaluateDamaDailyPurge('2026-12-06', { dateStr: '2026-12-07', hours: 8, minutes: 10 })).toEqual({
      shouldPurge: true,
      targetDate: '2026-12-07',
    });
  });

  it('matches discharged patients strictly by MRN first and blocks conflicting real MRNs', () => {
    const parsed = parseDamaWhatsAppMessage(USER_EXACT_SAMPLE, DEFAULT_DAMA_SOURCE_GROUP_ID)!;

    // Leading-zero MRN normalization match
    const byMrn = matchDamaForPatient({ mrn: '278085', name: 'Different Spelling' }, [parsed]);
    expect(byMrn?.damaType).toBe('Financial');

    // Conflicting real MRNs must NEVER match even if names match identically
    const blocked = matchDamaForPatient({ mrn: '0000999999', name: 'يحيى تامر محمد خليفه' }, [parsed]);
    expect(blocked).toBeNull();

    // Name fallback when discharged patient has no MRN
    const byName = matchDamaForPatient({ name: 'يحيى تامر محمد خليفة' }, [parsed]);
    expect(byName?.damaType).toBe('Financial');

    expect(formatDamaCellLabel('Financial')).toBe('DAMA - Financial');
    expect(formatDamaCellLabel('Personal')).toBe('DAMA - Personal');
    expect(formatDamaCellLabel(null)).toBe('—');
  });

  it('builds a Refined DAMA Excel sheet with the SVG header and 6 columns', async () => {
    const parsed = parseDamaWhatsAppMessage(USER_EXACT_SAMPLE, DEFAULT_DAMA_SOURCE_GROUP_ID)!;
    const workbook = new ExcelJS.Workbook();
    const headerSpy = vi.fn(async () => {});

    await addRefinedDamaSheet(workbook, [parsed], '2026-12-07', {
      applyRefinedHeaderFn: headerSpy,
    });

    expect(headerSpy).toHaveBeenCalledWith(workbook, expect.anything(), 'DAMA Cases as of Monday, 07/12/2026', 6);
    const sheet = workbook.getWorksheet('DAMA Cases');
    expect(sheet).toBeDefined();
    expect(sheet!.getRow(3).getCell(3).value).toBe('يحيى تامر محمد خليفه');
    expect(sheet!.getRow(3).getCell(4).value).toBe('278085');
    expect(sheet!.getRow(3).getCell(6).value).toBe('Financial');
  });
});
