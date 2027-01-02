import { describe, it, expect } from 'vitest';
import {
  findCashPatientBilling,
  formatEgpAmount,
  formatPatientSummary,
  isInsuredCashContract,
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

  it('detects Insured Cash contracts accurately', () => {
    expect(isInsuredCashContract('Insured', 'نقابة اطباء Cash')).toBe(true);
    expect(isInsuredCashContract('Insured', 'Next Care نكست كير cash')).toBe(true);
    expect(isInsuredCashContract('Insured', 'cash شركة سوميد')).toBe(true);
    expect(isInsuredCashContract('Insured', 'Elite M A +')).toBe(true);
    expect(isInsuredCashContract('Cash', 'Cash')).toBe(false);
    expect(isInsuredCashContract('Insured', '(AXA) شركة اكسا')).toBe(false);
  });

  it('extracts discount, explicit paidAmount, and isInsuredCash from debtRows & insuredDebtRows', () => {
    const icPatient: PatientRow = {
      ...basePatient,
      id: '0000278837',
      room: '416',
      payment: 'نقابة اطباء Cash',
    };
    const debtRows = [
      {
        mrn: '278837',
        room: '416',
        colD: 'Ahmed Hassan Mohamed',
        financialStatus: 'Insured',
        contractor: 'نقابة اطباء Cash',
        valZ: 142871.99,
        valAB: 82871.99,
        paidAmount: 60000,
        discount: 104194.25,
        isInsuredCash: true,
      },
    ];
    expect(findCashPatientBilling(icPatient, debtRows)).toEqual({
      total: 142871.99,
      remaining: 82871.99,
      paid: 60000,
      discount: 104194.25,
      isInsuredCash: true,
      source: 'debt_row',
    });

    // Also resolves from insuredDebtRows (e.g. Elite M A +)
    const elitePatient: PatientRow = {
      ...basePatient,
      id: '0000266951',
      room: '301',
      payment: 'Elite M A +',
    };
    const insuredDebtRows = [
      {
        mrn: '266951',
        room: '301',
        colD: 'Ahmed Hassan Mohamed',
        financialStatus: 'Insured',
        contractor: 'Elite M A +',
        totalInvoice: 16980.45,
        remainingAmount: 16980.45,
        paidAmount: 0,
        discount: 33361.5,
        isInsuredCash: true,
      },
    ];
    expect(findCashPatientBilling(elitePatient, [], [], undefined, insuredDebtRows)).toEqual({
      total: 16980.45,
      remaining: 16980.45,
      paid: 0,
      discount: 33361.5,
      isInsuredCash: true,
      source: 'debt_row',
    });
  });

  it('formats patient summary with LOS (without ALOS), Total Invoice, Discount (Insured Cash only), Paid, and Remaining', () => {
    const icPatient: PatientRow = {
      id: '0000278837',
      room: '416',
      name: 'Ahmed Hassan Mohamed',
      payment: 'نقابة اطباء Cash',
      type: 'Inpatient',
      date: '2026-12-25',
      doctor: 'Tarek',
    };
    const text = formatPatientSummary(icPatient, {
      zone: '4th Floor',
      los: '8',
      billing: {
        total: 142871.99,
        discount: 104194.25,
        paid: 60000,
        remaining: 82871.99,
        isInsuredCash: true,
        source: 'debt_row',
      },
    });
    expect(text).toBe(
      [
        'Patient: Ahmed Hassan Mohamed',
        'Room: 416 (4th Floor)',
        'MRN: 0000278837',
        'Physician: Dr. Tarek',
        'Payment: نقابة اطباء Cash',
        'Admitted: 2026-12-25',
        'LOS: 8 days',
        'Total Invoice: 142,871.99 EGP',
        'Discount: 104,194.25 EGP',
        'Paid: 60,000 EGP',
        'Remaining: 82,871.99 EGP',
      ].join('\n'),
    );
    expect(text).not.toContain('ALOS');
    expect(text).not.toContain('%');
  });

  it('omits Discount for non-Insured-Cash patients and cleanly omits missing LOS or billing', () => {
    const textCash = formatPatientSummary(basePatient, {
      zone: '4th Floor',
      los: 1,
      billing: {
        total: 22500,
        discount: 5000,
        paid: 20000,
        remaining: 2500,
        isInsuredCash: false,
        source: 'debt_row',
      },
    });
    expect(textCash).toContain('Physician: Dr. Tarek');
    expect(textCash).not.toContain('Dr. Dr.');
    expect(textCash).toContain('LOS: 1 day');
    expect(textCash).toContain('Total Invoice: 22,500 EGP');
    expect(textCash).not.toContain('Discount:');

    const textNoBilling = formatPatientSummary(basePatient, {
      zone: '4th Floor',
      los: null,
      billing: null,
    });
    expect(textNoBilling).not.toContain('LOS:');
    expect(textNoBilling).not.toContain('Total Invoice:');
  });
});
