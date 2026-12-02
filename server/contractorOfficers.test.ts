import { describe, it, expect } from 'vitest';
import { getResponsibleOfficer, isCashContractor, CASH_OFFICER_NAME } from './contractorOfficers.js';
import { getOverListPatients } from './orLogic.js';

describe('contractorOfficers', () => {
  it('maps عقد الرياض El Rayad to السياحة العلاجية instead of حسابات المرضى', () => {
    expect(isCashContractor('عقد الرياض El Rayad')).toBe(false);
    expect(getResponsibleOfficer('عقد الرياض El Rayad')).toBe('السياحة العلاجية');
    expect(getResponsibleOfficer('عقد الرياض')).toBe('السياحة العلاجية');
    expect(getResponsibleOfficer('El Rayad')).toBe('السياحة العلاجية');
  });

  it('routes all cash, cash-insured, and marketing cash contracts to حسابات المرضى', () => {
    const cashCases = [
      'Cash',
      '(CBE) البنك المركزي المصري cash',
      '(AMOC)الاسكندرية للزيوت المعدنية (اموك) Cash',
      'كاش - Bupa International - بوبا انترناشونال',
      'MT Cash',
      'MTالمرضي الكاش',
      '2026 Summer offers',
      'April-offer',
      'Elite M A',
      'VIP card',
      'Loyalty',
      'Billing at Cost',
      'British School of Alexandria',
      'Smile Train',
      'نادى الاتحاد لاعبين',
      'Sporting Clinics',
      'EQAS samples & alernative\u00a0to\u00a0PT',
    ];
    for (const c of cashCases) {
      expect(isCashContractor(c), `isCashContractor(${c})`).toBe(true);
      expect(getResponsibleOfficer(c), `getResponsibleOfficer(${c})`).toBe(CASH_OFFICER_NAME);
    }
    // Financial status cash override
    expect(getResponsibleOfficer('شركة فاركو', 'Cash')).toBe(CASH_OFFICER_NAME);
  });

  it('uses canonical officer names from the sheet and applies all reassignments', () => {
    // محمد ابو الوفا
    expect(getResponsibleOfficer('البنك المركزي Main')).toBe('محمد ابو الوفا');
    expect(getResponsibleOfficer('(MOPCO) (موبكو)شركة مصر لإنتاج الأسمدة')).toBe('محمد ابو الوفا');
    expect(getResponsibleOfficer('شركة سوميد Main')).toBe('محمد ابو الوفا');

    // ديانا (including former Hamza & Midor / EPROM Midor / Fathallah)
    expect(getResponsibleOfficer('(AMOC)شركة الاسكندرية للزيوت المعدنية (اموك)')).toBe('ديانا');
    expect(getResponsibleOfficer('شركة أنربك')).toBe('ديانا');
    expect(getResponsibleOfficer('(asppc) شركة اسبك')).toBe('ديانا');
    expect(getResponsibleOfficer('Next Care نكست كير')).toBe('ديانا');
    expect(getResponsibleOfficer('شركة الشرق الاوسط لتكرير البترول (ميدور)')).toBe('ديانا');
    expect(getResponsibleOfficer('(EPROM) ايبروم ميدور')).toBe('ديانا');
    expect(getResponsibleOfficer('شركة عائلة فتح الله')).toBe('ديانا');

    // محمد جابر (including DMS, Amreya Cement, EPROM ELAB, Seha One + Al-Mohandes, Petrolog Pharmacy)
    expect(getResponsibleOfficer('(EPROM) ايبروم ايلاب و مجمع')).toBe('محمد جابر');
    expect(getResponsibleOfficer('شركة الماسية للخدمات الطبية (D M S )')).toBe('محمد جابر');
    expect(getResponsibleOfficer('شركة اسمنت العامرية')).toBe('محمد جابر');
    expect(getResponsibleOfficer('صحة وان / المهندس للتأمين')).toBe('محمد جابر');
    expect(getResponsibleOfficer('بترولوج pls - صيدليه')).toBe('محمد جابر');

    // زياد (including Wadi El Nile, Petromaint, and WEPCO Pharmacy per approval)
    expect(getResponsibleOfficer('wadi el nile شركة وادى النيل للتأمين')).toBe('زياد');
    expect(getResponsibleOfficer('Alexandria Petroleum Maintenance CO.(Petromaint) بترومنت (الاسكندرية للصيانة البترولية)')).toBe('زياد');
    expect(getResponsibleOfficer('(wepco)شركة بترول الصحراء الغرييه')).toBe('زياد');
    expect(getResponsibleOfficer('الصيدلية لشركة ويبكو')).toBe('زياد');

    // زياد / طارق
    expect(getResponsibleOfficer('شركة مياه شرب الاسكندرية')).toBe('زياد / طارق');
    expect(getResponsibleOfficer('شركة مياة الشرب والصرف الصحى مطروح - صيدلية')).toBe('زياد / طارق');

    // طارق (including Exxon, North Sinai, NileSat, Suez Canal Authority, pharmacy variants)
    expect(getResponsibleOfficer('اكسون -اجل')).toBe('طارق');
    expect(getResponsibleOfficer('صيدلية شركة اكسون')).toBe('طارق');
    expect(getResponsibleOfficer('شمال سيناء للبترول - صيدليه')).toBe('طارق');
    expect(getResponsibleOfficer('شركة نايل سات - صيدلية')).toBe('طارق');
    expect(getResponsibleOfficer('هيئة قناة السويس - اجل')).toBe('طارق');

    // نادين (including Abu Qir Repeat Clinics & Ethydco 2026 typo)
    expect(getResponsibleOfficer('عيادات تكرار معاشات شركة ابوقير')).toBe('نادين');
    expect(getResponsibleOfficer('فحص ايثدكو 2026')).toBe('نادين');

    // ياسر سويلم
    expect(getResponsibleOfficer('El Ahly مؤسسة الاهلي للمشروعات')).toBe('ياسر سويلم');
    expect(getResponsibleOfficer('عقد فحص ELNG')).toBe('ياسر سويلم');

    // التسويق (non-cash Marketing)
    expect(getResponsibleOfficer('مصحة المستقبل')).toBe('التسويق');
  });

  it('maps Medical Tourism companies (including blank-officer MT contracts) to السياحة العلاجية', () => {
    const mtCases = [
      'الخليج الدولي',
      'Hussem Medical',
      'Bupa International - بوبا انترناشونال',
      'EMSA - TECHNIP',
      'Pan Marine شركة بان مارين',
      'WESIA GROUP',
      'Four Seasons Hotels and Resorts فنادق فور سيزونز',
      'SOS International',
      'WHO',
      // Blank-officer Medical Tourism Contracts
      'Connex',
      'Macrocare-VIP International',
      'Orch Med International',
      'أورك ميد – VIP',
      'QATAR ENERGY CHECKUP',
      'Royal Medical Service',
      'Valaris',
      'United Arab Emirates (UAE) Embassy سفارة دولة الامارات العربية المتحدة',
    ];
    for (const c of mtCases) {
      expect(getResponsibleOfficer(c), `MT(${c})`).toBe('السياحة العلاجية');
    }
  });

  it('inherits parent officer for blank sub-contracts and avoids false positives on unassigned companies', () => {
    // Parent-inherited blank sub-contracts
    expect(getResponsibleOfficer('انبي - الرعايه المنزليه')).toBe('نادين');
    expect(getResponsibleOfficer('فحص غازتك')).toBe('محمد جابر');
    expect(getResponsibleOfficer('فاركو سيف فارم')).toBe('زياد');
    expect(getResponsibleOfficer('فحص اسمنت العامريه')).toBe('محمد جابر');

    // Explicitly unassigned blank contracts (previously hit substring false positives)
    expect(getResponsibleOfficer('Agricultural Bank of Egypt (ABE) البنك الزراعي المصري')).toBe('-');
    expect(getResponsibleOfficer('مديرية الشباب و الرياضة')).toBe('-');
    expect(getResponsibleOfficer('شركة صيدليتى')).toBe('-');
    expect(getResponsibleOfficer('فحص طبى المهندس للتأمين')).toBe('-');
    expect(getResponsibleOfficer('القابضه للكهرباء فرع دمنهور')).toBe('-');
    expect(getResponsibleOfficer('MediConsult ميدى كونسلت للتأمين')).toBe('-');
  });
});

describe('getOverListPatients (30-column layout)', () => {
  it('extracts patient name, contractor, physician, and admission date without age/LOS column shifts', () => {
    const headerRow = new Array(30).fill('');
    headerRow[0] = 'AdmissionDate';
    headerRow[1] = 'Bed#';
    headerRow[2] = 'Patient Name';
    headerRow[3] = 'Age';
    headerRow[6] = 'Contractor Name';
    headerRow[12] = 'LOS';
    headerRow[14] = 'TreatingPhysicianName';

    const row30 = new Array(30).fill('');
    row30[0] = '17-11-2026 06:24';
    row30[1] = 'OR - 3';
    row30[2] = 'اسماء رشاد عثمان محمد';
    row30[3] = '46';
    row30[6] = 'عقد الرياض El Rayad';
    row30[12] = '1.008333333';
    row30[14] = 'د. احمد علي';

    const data = [new Array(30).fill(''), new Array(30).fill(''), headerRow, row30];
    const overList = getOverListPatients(data, []);

    expect(overList).toHaveLength(1);
    expect(overList[0].room).toBe('OR - 3');
    expect(overList[0].patientName).toBe('اسماء رشاد عثمان محمد');
    expect(overList[0].contractor).toBe('عقد الرياض El Rayad');
    expect(overList[0].physician).toBe('د. احمد علي');
  });
});
