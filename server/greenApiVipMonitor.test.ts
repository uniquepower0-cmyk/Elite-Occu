import { describe, it, expect } from 'vitest';
import {
  DEFAULT_VIP_GROUP_ID,
  createEmptyAutoVipState,
  doesMessageMentionPatient,
  prependVipNamesToText,
  rolloverAutoVipStateIfNeeded,
  processGreenApiVipWebhook,
  reconcilePendingVipMessages,
  uncategorizeAutoVip,
} from './services/greenApiVipMonitor';

const SAMPLE_PATIENTS = [
  { name: 'أحمد محمد علي حسن', room: '401 A' },
  { name: 'موسى إبراهيم السيد', room: 'ICU VIP 6' },
  { name: 'Sara Khaled Mansour', room: '305' },
];

describe('Green API Auto-VIP Monitor', () => {
  it('strictly ignores messages from any chat/group other than the VIP group', () => {
    const state = createEmptyAutoVipState('2026-12-01');
    const res = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'MSG-OTHER-1',
        timestamp: 1764590400,
        senderData: { chatId: '120363999999999999@g.us' },
        messageData: { textMessageData: { textMessage: 'حالة VIP احمد محمد علي' } },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Manual Case 1',
      currentState: state,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });

    expect(res.ignored).toBe(true);
    expect(res.added).toHaveLength(0);
    expect(res.nextVipCasesText).toBe('Manual Case 1');
    expect(res.vipTextChanged).toBe(false);
  });

  it('matches Arabic orthographic variants (أ/ا, ى/ي) and prepends at TOP of vipCasesText', () => {
    const state = createEmptyAutoVipState('2026-12-01');
    const res = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'MSG-VIP-1',
        timestamp: 1764590400,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: {
          textMessageData: {
            textMessage: 'يا جماعة حالة د. احمد محمد علي في 401 مهمة جداً VIP',
          },
        },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Existing Manual VIP 1\nExisting Manual VIP 2',
      currentState: state,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });

    expect(res.ignored).toBe(false);
    expect(res.vipTextChanged).toBe(true);
    expect(res.added).toHaveLength(1);
    expect(res.added[0].name).toBe('أحمد محمد علي حسن');
    expect(res.added[0].room).toBe('401 A');

    // Auto-detected VIP MUST appear at the TOP before existing manual VIP cases
    const lines = res.nextVipCasesText.split('\n');
    expect(lines[0]).toBe('أحمد محمد علي حسن');
    expect(lines[1]).toBe('Existing Manual VIP 1');
    expect(lines[2]).toBe('Existing Manual VIP 2');
    expect(res.nextState.lastMessageTimestamp).toBeTruthy();
    expect(res.nextState.autoAddedToday).toHaveLength(1);
  });

  it('matches ى/ي Arabic variant and deduplicates duplicate idMessage webhooks', () => {
    const state = createEmptyAutoVipState('2026-12-01');
    const payload = {
      typeWebhook: 'incomingMessageReceived',
      idMessage: 'MSG-VIP-2',
      timestamp: 1764590500,
      senderData: { chatId: DEFAULT_VIP_GROUP_ID },
      messageData: {
        extendedTextMessageData: { text: 'المريض موسي ابراهيم السيد حالة VIP' },
      },
    };

    const first = processGreenApiVipWebhook({
      payload,
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: '',
      currentState: state,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });
    expect(first.added).toHaveLength(1);
    expect(first.added[0].name).toBe('موسى إبراهيم السيد');

    const second = processGreenApiVipWebhook({
      payload,
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: first.nextVipCasesText,
      currentState: first.nextState,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });
    expect(second.ignored).toBe(true);
    expect(second.reason).toBe('duplicate_message_id');
    expect(second.added).toHaveLength(0);
  });

  it('uncategorizeAutoVip removes from vipCasesText + autoAddedToday and prevents re-adding', () => {
    const state = createEmptyAutoVipState('2026-12-01');
    const added = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'MSG-VIP-3',
        timestamp: 1764590600,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: { textMessageData: { textMessage: 'VIP Sara Khaled Mansour' } },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Manual Case A',
      currentState: state,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });

    expect(added.nextVipCasesText).toContain('Sara Khaled Mansour');

    const uncat = uncategorizeAutoVip({
      name: 'Sara Khaled Mansour',
      currentVipCasesText: added.nextVipCasesText,
      currentState: added.nextState,
    });

    expect(uncat.nextVipCasesText).toBe('Manual Case A');
    expect(uncat.nextState.autoAddedToday).toHaveLength(0);
    expect(uncat.nextState.dismissedNames).toContain('sara khaled mansour');

    // A new message mentioning the same patient must NOT re-add them
    const retry = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'MSG-VIP-4',
        timestamp: 1764590700,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: { textMessageData: { textMessage: 'Again VIP Sara Khaled Mansour' } },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: uncat.nextVipCasesText,
      currentState: uncat.nextState,
      activePatients: SAMPLE_PATIENTS,
      currentCairoDateStr: '2026-12-01',
    });

    expect(retry.added).toHaveLength(0);
    expect(retry.nextVipCasesText).toBe('Manual Case A');
  });

  it('11:59 PM daily rollover clears autoAddedToday display list while preserving dismissedNames & lastMessageTimestamp', () => {
    const initial = {
      dayKey: '2026-12-01',
      autoAddedToday: [{ name: 'أحمد محمد علي حسن', room: '401 A', addedAt: '2026-12-01T10:00:00.000Z' }],
      dismissedNames: ['sara khaled mansour'],
      processedMessageIds: ['MSG-1'],
      lastMessageTimestamp: '2026-12-01T21:55:00.000Z',
      lastMessageId: 'MSG-1',
    };

    const { state: next, rolledOver } = rolloverAutoVipStateIfNeeded(initial, '2026-12-02');
    expect(rolledOver).toBe(true);
    expect(next.dayKey).toBe('2026-12-02');
    expect(next.autoAddedToday).toHaveLength(0);
    // Persistent fields MUST remain intact
    expect(next.dismissedNames).toEqual(['sara khaled mansour']);
    expect(next.processedMessageIds).toEqual(['MSG-1']);
    expect(next.lastMessageTimestamp).toBe('2026-12-01T21:55:00.000Z');
  });

  it('doesMessageMentionPatient avoids false positives on single common first names', () => {
    expect(doesMessageMentionPatient('أحمد جه النهاردة', 'أحمد محمد علي حسن')).toBe(false);
    // Repeated token in patient name ("احمد محمد محمد ضيف") must NOT match a single "محمد"
    expect(doesMessageMentionPatient('محمد جه النهاردة', 'احمد محمد محمد ضيف')).toBe(false);
    expect(doesMessageMentionPatient('أحمد محمد في 401', 'أحمد محمد علي حسن')).toBe(true);
    // Compound Egyptian Arabic names ("عبد الحليم" vs "عبدالحليم", "ابو الوفا" vs "ابوالوفا")
    expect(doesMessageMentionPatient('حالة أحمد سالم عبد الحليم مهمة', 'احمد سالم عبدالحليم متولي')).toBe(true);
    expect(doesMessageMentionPatient('VIP ابو الوفا عبد الحكيم', 'ابوالوفا عبدالحكيم محمود احمد')).toBe(true);
    // Room number + 1 name token fallback
    expect(doesMessageMentionPatient('حالة فخري غرفة 317 VIP', 'فخري عبدالحفيظ حبيب سعد', 'Bed 317')).toBe(true);
  });

  it('prependVipNamesToText avoids duplicating names already present', () => {
    const existing = 'أحمد محمد علي حسن\nManual VIP';
    expect(prependVipNamesToText(existing, ['احمد محمد علي'])).toBe(existing);
  });

  it('matches English messages against Arabic hospital patient names via Egyptian phonetic skeleton', () => {
    const arabicPatients = [
      { name: 'احمد سالم عبدالحليم متولي', room: 'ICU Bed 7' },
      { name: 'عمرو ابراهيم عبدالمحسن عبدالباقي', room: 'ICU VIP 3' },
      { name: 'فخري عبدالحفيظ حبيب سعد', room: 'Bed 317' },
    ];
    expect(doesMessageMentionPatient('VIP case Ahmed Salem in ICU', arabicPatients[0].name, arabicPatients[0].room)).toBe(true);
    expect(doesMessageMentionPatient('Please prioritize Amr Ibrahim', arabicPatients[1].name, arabicPatients[1].room)).toBe(true);
    expect(doesMessageMentionPatient('Fakhry 317 is VIP', arabicPatients[2].name, arabicPatients[2].room)).toBe(true);
    // Single common English name must NOT false-match
    expect(doesMessageMentionPatient('Dr Ahmed arrived', arabicPatients[0].name, arabicPatients[0].room)).toBe(false);
  });

  it('records non-PII diagnostics (lastOutcome, lastMessageType, lastActivePatientsCount) and supports edited/quoted payloads', () => {
    const state = createEmptyAutoVipState('2026-12-04');
    const editedRes = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'outgoingMessageReceived',
        idMessage: 'EDIT-1',
        timestamp: 1764815774,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: {
          typeMessage: 'editedMessage',
          editedMessageData: { textMessage: 'VIP Ahmed Salem Metwally' },
        },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Manual VIP',
      currentState: state,
      activePatients: [{ name: 'احمد سالم عبدالحليم متولي', room: 'ICU Bed 7' }],
      currentCairoDateStr: '2026-12-04',
    });

    expect(editedRes.added).toHaveLength(1);
    expect(editedRes.nextState.lastWebhookType).toBe('outgoingMessageReceived');
    expect(editedRes.nextState.lastMessageType).toBe('editedMessage');
    expect(editedRes.nextState.lastActivePatientsCount).toBe(1);
    expect(editedRes.nextState.lastOutcome).toBe('matched_1');
  });

  it('matches عبدالله محمد السعيد عبدالله accurately without being blocked by اشرف عبدالله محمد عبدالله or false-matching physician names', () => {
    const existingVip = '2- اشرف عبدالله محمد عبدالله....عنايه عامه\n6- هند احمد محمد محمود | Room 317';
    const activePatients = [
      { name: 'عبدالله محمد السعيد عبدالله', room: 'ICU Bed 1' },
      { name: 'سامي عبدالله حسن محمد', room: 'ICU Bed 5' },
      { name: 'عماد محمد محمود احمد', room: 'Bed 320' },
    ];
    const msg = `Patient: عبدالله محمد السعيد عبدالله
Room: ICU 1 (INTENSIVE CARE UNIT (ICU))
MRN: 215584
Physician: Dr. Mohamed Abdelaleem Mohamed Abdelaalem
Payment: نقابة اطباء Cash
Admitted: 03-12-2026 19:00`;

    const res = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'outgoingMessageReceived',
        idMessage: 'ABD-1',
        timestamp: 1764817000,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: msg } },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: existingVip,
      currentState: createEmptyAutoVipState('2026-12-04'),
      activePatients,
      currentCairoDateStr: '2026-12-04',
    });

    expect(res.added).toHaveLength(1);
    expect(res.added[0].name).toBe('عبدالله محمد السعيد عبدالله');
    expect(res.nextVipCasesText.split('\n')[0]).toBe('عبدالله محمد السعيد عبدالله');
  });

  it('buffers pre-sync VIP messages (e.g. فريد كريم محمد سميح) and auto-matches once HIS syncs them', () => {
    // 1. Message arrives BEFORE Python HIS sync has فريد كريم محمد سميح
    const msg = 'وصول حاله فريد كريم محمد سميح\nغرفه 402-A \nد / شريف حجازي';
    const step1 = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'FARID-PRE-1',
        timestamp: 1764825000,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: msg } },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Manual VIP 1',
      currentState: createEmptyAutoVipState('2026-12-04'),
      activePatients: [{ name: 'أحمد محمد علي حسن', room: '401 A' }],
      currentCairoDateStr: '2026-12-04',
    });

    expect(step1.added).toHaveLength(0);
    expect(step1.nextState.lastOutcome).toBe('buffered_pending_sync');
    expect(step1.nextState.pendingMessages).toHaveLength(1);

    // 2. Next HIS sync brings فريد كريم محمد سميح into entries / OR / occupancy
    const step2 = reconcilePendingVipMessages({
      currentVipCasesText: step1.nextVipCasesText,
      currentState: step1.nextState,
      activePatients: [
        { name: 'أحمد محمد علي حسن', room: '401 A' },
        { name: 'فريد كريم محمد سميح', room: '402-A' },
      ],
      currentCairoDateStr: '2026-12-04',
      nowMs: 1764825000 * 1000 + 15 * 60 * 1000,
    });

    expect(step2.added).toHaveLength(1);
    expect(step2.added[0].name).toBe('فريد كريم محمد سميح');
    expect(step2.nextVipCasesText.split('\n')[0]).toBe('فريد كريم محمد سميح');
    expect(step2.nextState.pendingMessages).toHaveLength(0);
    expect(step2.nextState.lastOutcome).toBe('reconciled_1');
  });

  it('extracts BOTH reply text and quotedMessage text so replies like "تم التوصية" still detect the quoted patient', () => {
    const res = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'QUOTED-FARID-1',
        timestamp: 1764826118,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: {
          typeMessage: 'quotedMessage',
          extendedTextMessageData: { text: 'تم التوصية يادكتور' },
          quotedMessage: {
            textMessage: 'وصول حاله فريد كريم محمد سميح\nغرفه 402-A \nد / شريف حجازي',
          },
        },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: 'Manual VIP 1',
      currentState: createEmptyAutoVipState('2026-12-04'),
      activePatients: [{ name: 'فريد كريم محمد سميح', room: '402-A' }],
      currentCairoDateStr: '2026-12-04',
    });

    expect(res.added).toHaveLength(1);
    expect(res.added[0].name).toBe('فريد كريم محمد سميح');
    expect(res.nextVipCasesText.split('\n')[0]).toBe('فريد كريم محمد سميح');
  });

  it('tags already-admitted webhook matches as webhook_already_admitted with MRN, while pre-admission pending matches are tagged pending_reconciled', () => {
    // Regression modeled on 2026-12-27 incident (MRN 75414 already admitted in Bed 325)
    const webhookRes = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'ACC3D8254A2D6B1F25C79C32BA259E6D',
        timestamp: 1798370447,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: {
          typeMessage: 'textMessage',
          textMessageData: {
            textMessage:
              '🏥 *VIP Patient*\n━━━━━━━━━━━━━━━━━━━━\n• *Patient:* نيفين عمرو عبدالحميد احمد\n• *MRN:* 75414\n• *To:* Bed 325',
          },
        },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: '',
      currentState: createEmptyAutoVipState('2026-12-27'),
      activePatients: [
        { name: 'نيفين عمرو عبدالحميد احمد', room: 'Bed 325', mrn: '75414' },
      ],
      currentCairoDateStr: '2026-12-27',
    });

    expect(webhookRes.added).toHaveLength(1);
    expect(webhookRes.added[0].name).toBe('نيفين عمرو عبدالحميد احمد');
    expect(webhookRes.added[0].mrn).toBe('75414');
    expect(webhookRes.added[0].matchSource).toBe('webhook_already_admitted');

    // Contrast: pre-admission message buffered first, then matched later on HIS sync
    const buffered = processGreenApiVipWebhook({
      payload: {
        typeWebhook: 'incomingMessageReceived',
        idMessage: 'PRE-ADM-NEW-VIP-1',
        timestamp: 1798371000,
        senderData: { chatId: DEFAULT_VIP_GROUP_ID },
        messageData: {
          typeMessage: 'textMessage',
          textMessageData: { textMessage: 'وصول حاله كريم طارق محمود حسن' },
        },
      },
      vipGroupId: DEFAULT_VIP_GROUP_ID,
      currentVipCasesText: webhookRes.nextVipCasesText,
      currentState: webhookRes.nextState,
      activePatients: [
        { name: 'نيفين عمرو عبدالحميد احمد', room: 'Bed 325', mrn: '75414' },
      ],
      currentCairoDateStr: '2026-12-27',
    });

    expect(buffered.added).toHaveLength(0);
    expect(buffered.nextState.pendingMessages).toHaveLength(1);

    const reconciled = reconcilePendingVipMessages({
      currentVipCasesText: buffered.nextVipCasesText,
      currentState: buffered.nextState,
      activePatients: [
        { name: 'نيفين عمرو عبدالحميد احمد', room: 'Bed 325', mrn: '75414' },
        { name: 'كريم طارق محمود حسن', room: 'Bed 410', mrn: '99123' },
      ],
      currentCairoDateStr: '2026-12-27',
      nowMs: 1798371000 * 1000 + 10 * 60 * 1000,
    });

    expect(reconciled.added).toHaveLength(1);
    expect(reconciled.added[0].mrn).toBe('99123');
    expect(reconciled.added[0].matchSource).toBe('pending_reconciled');
  });
});
