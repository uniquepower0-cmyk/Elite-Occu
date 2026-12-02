import { describe, it, expect } from 'vitest';
import {
  isOperatingRoom,
  filterPatientData,
  extractDischargedPatients,
  isCashPayment,
  getGroup,
  calculateStats,
  normalizeArabicName,
  isClientNameMatch,
  getAccommodationCategory,
  normalizeRowsArray,
  PatientRow,
} from './occupancy';

describe('Hospital Occupancy Business Logic', () => {
  describe('isOperatingRoom', () => {
    it('identifies standard OR rooms and codes', () => {
      expect(isOperatingRoom('OR-1')).toBe(true);
      expect(isOperatingRoom('OR 2')).toBe(true);
      expect(isOperatingRoom('OR3')).toBe(true);
      expect(isOperatingRoom('or-12')).toBe(true);
      expect(isOperatingRoom('operating room')).toBe(true);
      expect(isOperatingRoom('operation room 4')).toBe(true);
      expect(isOperatingRoom('operating theatre')).toBe(true);
      expect(isOperatingRoom('recovery room')).toBe(true);
      expect(isOperatingRoom('OR')).toBe(true);
    });

    it('rejects general ward and inpatient rooms', () => {
      expect(isOperatingRoom('301')).toBe(false);
      expect(isOperatingRoom('402 A')).toBe(false);
      expect(isOperatingRoom('ICU 1')).toBe(false);
      expect(isOperatingRoom('CCU 2')).toBe(false);
      expect(isOperatingRoom('105 - 1')).toBe(false);
      expect(isOperatingRoom('')).toBe(false);
    });
  });

  describe('filterPatientData', () => {
    it('returns empty array when rawData is empty or short', () => {
      expect(filterPatientData([])).toEqual([]);
      expect(filterPatientData([['header'], ['sub'], ['title']])).toEqual([]);
    });

    it('parses valid spreadsheet rows starting from row 4 (index 3)', () => {
      const raw = [
        ['Sheet Title'],
        ['Hospital Name'],
        ['Bed', 'Patient Name', 'Doctor', 'Contractor', 'Admission Date'],
        ['301', 'John Doe', 'Dr. Smith', 'Cash', '2026-10-10'],
        ['302', 'Jane Smith', 'Dr. Adams', 'Bupa', '2026-10-11'],
        ['OR-1', 'Should Be Excluded', 'Dr. Surgeon', 'Cash', '2026-10-11'],
        ['Daycase Room', 'Excluded Name', 'Dr. X', 'Cash', '2026-10-11'],
        ['Bed', 'Patient', 'Header', 'Repeat', 'Date'], // Header repeat
      ];

      const result = filterPatientData(raw);
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        room: '301',
        id: '',
        name: 'John Doe',
        type: '',
        doctor: 'Dr. Smith',
        payment: 'Cash',
        date: '2026-10-10',
        notes: '',
      });
      expect(result[1].name).toBe('Jane Smith');
    });

    it('filters out excluded keywords such as dialysis and homecare', () => {
      const raw = [
        ['H1'], ['H2'], ['H3'],
        ['305', 'Dialysis Patient', 'Dr. Nephro', 'Cash', '2026-10-10'],
        ['306', 'Home Care Visit', 'Dr. Home', 'Cash', '2026-10-10'],
        ['307', 'Valid Inpatient', 'Dr. General', 'Insurance', '2026-10-10'],
      ];

      const result = filterPatientData(raw);
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Valid Inpatient');
    });
  });

  describe('extractDischargedPatients', () => {
    it('identifies discharged patients that were present yesterday but missing today', () => {
      const yesterday: PatientRow[] = [
        { room: '301', id: '', name: 'Ahmed Ali', type: '', payment: 'Cash', date: '2026-10-09' },
        { room: '302', id: '', name: 'Sara Mohamed', type: '', payment: 'Bupa', date: '2026-10-09' },
        { room: 'ICU 1', id: '', name: 'Omar Khaled', type: '', payment: 'Cash', date: '2026-10-08' },
      ];

      const today: PatientRow[] = [
        { room: '301', id: '', name: 'Ahmed Ali', type: '', payment: 'Cash', date: '2026-10-09' },
        { room: 'ICU 1', id: '', name: 'Omar Khaled', type: '', payment: 'Cash', date: '2026-10-08' },
      ];

      const discharged = extractDischargedPatients(yesterday, today);
      expect(discharged).toHaveLength(1);
      expect(discharged[0].name).toBe('Sara Mohamed');
      expect(discharged[0].room).toBe('302');
    });

    it('handles spacing and casing when matching patient names', () => {
      const yesterday: PatientRow[] = [
        { room: '301', id: '', name: '  Ahmed Ali  ', type: '', payment: 'Cash', date: '2026-10-09' },
      ];
      const today: PatientRow[] = [
        { room: '301', id: '', name: 'ahmed ali', type: '', payment: 'Cash', date: '2026-10-09' },
      ];

      expect(extractDischargedPatients(yesterday, today)).toHaveLength(0);
    });
  });

  describe('isCashPayment', () => {
    it('identifies cash and self-pay variants in English and Arabic', () => {
      expect(isCashPayment('Cash')).toBe(true);
      expect(isCashPayment('CASH')).toBe(true);
      expect(isCashPayment('نقدي')).toBe(true);
      expect(isCashPayment('نقدى')).toBe(true);
      expect(isCashPayment('كاش')).toBe(true);
    });

    it('rejects insurance and corporate contracts', () => {
      expect(isCashPayment('Bupa')).toBe(false);
      expect(isCashPayment('Tawuniya')).toBe(false);
      expect(isCashPayment('GlobeMed')).toBe(false);
      expect(isCashPayment('')).toBe(false);
    });
  });

  describe('getGroup', () => {
    it('correctly maps room numbers to zones and critical care units', () => {
      expect(getGroup('305')).toBe('ZONE A (ROOMS 301-319)');
      expect(getGroup('319')).toBe('ZONE A (ROOMS 301-319)');
      expect(getGroup('325')).toBe('ZONE B (ROOMS 320-329)');
      expect(getGroup('331 A')).toBe('ZONE C (ROOMS 330-332)');
      expect(getGroup('405 B')).toBe('4TH FLOOR (ROOMS 401-422)');
      expect(getGroup('ICU 3')).toBe('INTENSIVE CARE UNIT (ICU)');
      expect(getGroup('VIP ICU 1')).toBe('VIP ICU');
      expect(getGroup('CCU 4')).toBe('CORONARY CARE UNIT (CCU)');
      expect(getGroup('PICU 2')).toBe('PEDIATRIC INTENSIVE CARE (PICU)');
      expect(getGroup('NICU 1')).toBe('NEONATAL INTENSIVE CARE (NICU)');
    });
  });

  describe('calculateStats', () => {
    it('aggregates zone totals and calculates occupancy', () => {
      const patients: PatientRow[] = [
        { room: '301', id: '', name: 'Patient 1', type: '', payment: 'Cash', date: '2026-10-10' },
        { room: '302', id: '', name: 'Patient 2', type: '', payment: 'Bupa', date: '2026-10-10' },
        { room: 'ICU 1', id: '', name: 'Patient 3', type: '', payment: 'Cash', date: '2026-10-10' },
      ];

      const stats = calculateStats(patients);
      expect(stats.length).toBeGreaterThan(0);

      const zoneA = stats.find(s => s.name === 'Zone A');
      expect(zoneA).toBeDefined();
      expect(zoneA?.occupied).toBe(2);
      expect(zoneA?.total).toBe(19);

      const icuAndVip = stats.find(s => s.name === 'ICU & VIP');
      expect(icuAndVip).toBeDefined();
      expect(icuAndVip?.occupied).toBe(1);
      expect(icuAndVip?.total).toBe(21);
    });
  });

  describe('normalizeArabicName & isClientNameMatch', () => {
    it('normalizes alef variants and yaa in Arabic names', () => {
      expect(normalizeArabicName('أحمد')).toBe('احمد');
      expect(normalizeArabicName('إبراهيم')).toBe('ابراهيم');
      expect(normalizeArabicName('مروة')).toBe('مروه');
      expect(normalizeArabicName('على')).toBe('علي');
    });

    it('matches patient names across orthographic variations', () => {
      expect(isClientNameMatch('أحمد محمد علي', 'احمد محمد على')).toBe(true);
      expect(isClientNameMatch('د. خالد إبراهيم', 'خالد ابراهيم')).toBe(true);
      expect(isClientNameMatch('John Doe', 'John Doe')).toBe(true);
      expect(isClientNameMatch('John Doe', 'Jane Smith')).toBe(false);
    });
  });

  describe('getAccommodationCategory', () => {
    it('matches the authoritative accommodation degree sheet for all rooms and flexible suites', () => {
      // Panorama
      expect(getAccommodationCategory('306')).toBe('بانوراما');

      // Royal Suite (whole 330, 401, 405, 408)
      for (const r of ['330', '401', '405', '408']) {
        expect(getAccommodationCategory(r)).toBe('رويال سويت');
      }

      // Imperial Suite (whole 331, 332, 402, 403, 404)
      for (const r of ['331', '332', '402', '403', '404']) {
        expect(getAccommodationCategory(r)).toBe('امبريال سويت');
      }

      // First Normal (أولي عاديه)
      for (const r of ['307', '308', '318', '319', '328', '329', '406', '407', '409', '410', '411', '330 B', '330B', '401 B', '401B', '405 A', '405A', '405 B', '405B']) {
        expect(getAccommodationCategory(r)).toBe('أولي عاديه');
      }

      // Premium South (مميز جنوبي)
      for (const r of ['102', '103', '106', '107', '314', '315', '316', '317', '320', '321', '322', '323', '324', '325', '326', '327', '415', '416', '417', '418', '419', '420', '421', '422']) {
        expect(getAccommodationCategory(r)).toBe('مميز جنوبي');
      }

      // Premium North (مميز شمالي)
      for (const r of ['301', '302', '303', '304', '305', '330 A', '330A', '331 A', '331 B', '332 A', '332 B', '401 A', '401A', '402 A', '402 B', '403 A', '403 B', '404 A', '404 B']) {
        expect(getAccommodationCategory(r)).toBe('مميز شمالي');
      }

      // Junior Suite (جونيور سويت)
      for (const r of ['309', '310', '311', '312', '313', '412', '413', '414']) {
        expect(getAccommodationCategory(r)).toBe('جونيور سويت');
      }

      // Day Case
      for (const r of ['101 - 1', '101-2', '104 - 1', '104-2', '105 - 1', '105-2']) {
        expect(getAccommodationCategory(r)).toBe('Day Case');
      }
    });
  });

  describe('normalizeRowsArray', () => {
    it('handles empty, null, or malformed inputs safely', () => {
      expect(normalizeRowsArray(null)).toEqual([]);
      expect(normalizeRowsArray(undefined)).toEqual([]);
      expect(normalizeRowsArray([])).toEqual([]);
      expect(normalizeRowsArray('')).toEqual([]);
      expect(normalizeRowsArray('invalid json')).toEqual([]);
    });

    it('preserves existing 2D array of arrays', () => {
      const arr = [
        ['AdmissionDate', 'Bed', 'MRN', 'Patient'],
        ['2026-10-14', 'Room 301', '12345', 'John Doe']
      ];
      expect(normalizeRowsArray(arr)).toBe(arr);
    });

    it('normalizes Supabase/RTDB object array with Unnamed columns', () => {
      const objArray = [
        { 'No filters applied': 'AdmissionDate', 'Unnamed: 1': 'Bed', 'Unnamed: 2': 'MRN', 'Unnamed: 3': 'Patient' },
        { 'No filters applied': '2026-10-14', 'Unnamed: 1': 'Room 401 A', 'Unnamed: 2': '0000267465', 'Unnamed: 3': 'عزه حسن' }
      ];
      const normalized = normalizeRowsArray(objArray);
      expect(Array.isArray(normalized)).toBe(true);
      expect(normalized.length).toBe(2);
      expect(Array.isArray(normalized[0])).toBe(true);
      expect(normalized[0][0]).toBe('AdmissionDate');
      expect(normalized[0][1]).toBe('Bed');
      expect(normalized[0][2]).toBe('MRN');
      expect(normalized[0][3]).toBe('Patient');
      expect(normalized[1][0]).toBe('2026-10-14');
      expect(normalized[1][1]).toBe('Room 401 A');
      expect(normalized[1][2]).toBe('0000267465');
      expect(normalized[1][3]).toBe('عزه حسن');
    });

    it('normalizes named object properties into positional columns', () => {
      const namedObjs = [
        { room: 'Room 305', mrn: '9876', name: 'Ahmed Ali', doctor: 'Dr. Tarek', date: '2026-10-14' }
      ];
      const normalized = normalizeRowsArray(namedObjs);
      expect(normalized.length).toBe(1);
      expect(normalized[0][1]).toBe('Room 305');
      expect(normalized[0][2]).toBe('9876');
      expect(normalized[0][3]).toBe('Ahmed Ali');
      expect(normalized[0][22]).toBe('Dr. Tarek');
      expect(normalized[0][0]).toBe('2026-10-14');
    });

    it('unwraps nested payload objects (e.g., { current: [...] })', () => {
      const nested = {
        current: [
          ['2026-10-14', '302', '111', 'Sara']
        ]
      };
      const normalized = normalizeRowsArray(nested);
      expect(normalized.length).toBe(1);
      expect(normalized[0][1]).toBe('302');
    });
  });

  describe('filterPatientData with object arrays (boundary resilience)', () => {
    it('successfully extracts patients from Supabase object array', () => {
      const objData = [
        { 'No filters applied': 'AdmissionDate', 'Unnamed: 1': 'Bed', 'Unnamed: 2': 'MRN', 'Unnamed: 3': 'Patient' },
        { 'No filters applied': '2026-10-14', 'Unnamed: 1': 'Room 401 A', 'Unnamed: 2': '0000267465', 'Unnamed: 3': 'عزه حسن' },
        { 'No filters applied': '2026-10-14', 'Unnamed: 1': 'OR - 1', 'Unnamed: 2': '0000999999', 'Unnamed: 3': 'مريض عمليات' }
      ];
      const patients = filterPatientData(objData);
      expect(patients.length).toBe(1);
      expect(patients[0].room).toBe('401 A');
      expect(patients[0].id).toBe('0000267465');
      expect(patients[0].name).toBe('عزه حسن');
    });
  });
});
