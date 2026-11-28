import { describe, it, expect } from 'vitest';
import {
  findCashPatientBilling,
  formatEgpAmount,
  parseCurrencyNumber,
} from './patientBilling';
import type { PatientRow } from '../logic/occupancy';

const basePatient: PatientRow = {
  id: '0012345',
  room: '405 A',
  name: 'Ahmed Hassan Mohamed',
  payment: 'Cash',
  type: 'Inpatient',
  date: '2026-11-28',
  doctor: 'Dr. Tarek',
};

describe('patientBilling', () => {
  it('parses currency strings and numbers cleanly', () => {
    expect(parseCurrencyNumber('45,200.50')).toBe(45200.5);
    expect(parseCurrencyNumber('EGP 12,000')).toBe(12000);
    expect(parseCurrencyNumber(0)).toBe(0);
    expect(parseCurrencyNumber('-')).toBeNull();
    expect(parseCurrencyNumber('')).toBeNull();
  });

  it('matches cash patient billing from debtRows by normalized MRN first', () => {
    const debtRows = [
      { mrn: '12345', room: '405 A', colD: 'Ahmed Hassan Mohamed', valZ: 45200, valAB: 15200 },
      { mrn: '99999', room: '406', colD: 'Other Patient', valZ: 10000, valAB: 5000 },
    ];
    const result = findCashPatientBilling(basePatient, debtRows);
    expect(result).toEqual({
      total: 45200,
      remaining: 15200,
      paid: 30000,
      source: 'debt_row',
    });
  });

  it('matches by room + name when MRN is missing and supports totalInvoice/remainingAmount keys', () => {
    const noMrnPatient: PatientRow = { ...basePatient, id: '' };
    const debtRows = [
      { room: 'Room 405 A', colD: 'Ahmed Hassan Mohamed', totalInvoice: 22500, remainingAmount: 2500 },
    ];
    const result = findCashPatientBilling(noMrnPatient, debtRows);
    expect(result).toEqual({
      total: 22500,
      remaining: 2500,
      paid: 20000,
      source: 'debt_row',
    });
  });

  it('falls back to raw occupancy rows for settled zero-balance cash patients', () => {
    const header = new Array(30).fill('');
    header[1] = 'Bed';
    header[2] = 'MRN';
    header[3] = 'Patient Name';
    header[25] = 'Invoice Total';
    header[27] = 'Remaining';

    const row = new Array(30).fill('');
    row[1] = '405 A';
    row[2] = '12345';
    row[3] = 'Ahmed Hassan Mohamed';
    row[25] = '18,500';
    row[27] = '0';

    const result = findCashPatientBilling(basePatient, [], [header, row]);
    expect(result).toEqual({
      total: 18500,
      remaining: 0,
      paid: 18500,
      source: 'occupancy_row',
    });
  });

  it('formats EGP currency amounts cleanly', () => {
    expect(formatEgpAmount(45200)).toBe('45,200 EGP');
    expect(formatEgpAmount(1250.5)).toBe('1,250.50 EGP');
    expect(formatEgpAmount(0)).toBe('0 EGP');
  });
});
