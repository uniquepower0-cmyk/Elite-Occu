/**
 * Business logic migrated from Google Apps Script
 */

export const KEYWORDS_TO_EXCLUDE = ["homecare", "home care", "wellbaby", "well baby", "dialysis", "diyalsis room", "diyalsis", "endoscopy operation theatre", "operation room", "cath lab operation theatre", "day case", "daycase"];

const REGEX_OR_1 = /^or-\d+$/;
const REGEX_OR_2 = /^or\d+$/;
const REGEX_OR_WORD = /\bor\b/i;
const REGEX_OR_NUM = /\bor\d+/i;
const REGEX_OR_DASH = /\bor\s*-\s*\d+/i;
const REGEX_SPACES = /\s+/g;

export function isOperatingRoom(roomStr: string): boolean {
  if (!roomStr) return false;
  const bLower = String(roomStr).trim().toLowerCase();
  const clean = bLower.replace(REGEX_SPACES, "");
  
  return REGEX_OR_1.test(clean) ||
         REGEX_OR_2.test(clean) ||
         bLower === "or" ||
         bLower.startsWith("or ") ||
         bLower.startsWith("or-") ||
         bLower.startsWith("or -") ||
         bLower.includes("operating room") ||
         bLower.includes("operation room") ||
         bLower.includes("operating theatre") ||
         bLower.includes("recovery room") ||
         REGEX_OR_WORD.test(bLower) || 
         REGEX_OR_NUM.test(bLower) || 
         REGEX_OR_DASH.test(bLower);
}

export function isCompanionBed(roomStr: string): boolean {
  if (!roomStr) return false;
  const s = String(roomStr).trim();
  if (!s) return false;
  return (
    /(?:companion|مرافق)/i.test(s) ||
    /^(?:bed|room|الغرفة|غرفة)?\s*\d{3}\s*[ab]?\s*(?:-\s*[12]\s*|-\s*)?c(?:\s*(?:\d+|i{1,3}))?$/i.test(s) ||
    /^(?:bed|room|الغرفة|غرفة)?\s*(?:405\s*d|421\s*b)$/i.test(s)
  );
}

export interface PatientRow {
  room: string;
  id: string;
  name: string;
  type: string;
  payment: string;
  date: string;
  doctor?: string;
  notes?: string;
}

export function cleanRoomStr(s: string): string {
  if (!s) return "";
  return String(s)
    .toUpperCase()
    .replace(/ROOM/g, "")
    .replace(/BED/g, "")
    .replace(/الغرفة/g, "")
    .replace(/غرفة/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeRowsArray(rows: any): any[][] {
  if (!rows) return [];
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows);
    } catch (_) {
      return [];
    }
  }
  if (!Array.isArray(rows)) {
    if (rows && typeof rows === 'object') {
      if (Array.isArray(rows.rows)) rows = rows.rows;
      else if (Array.isArray(rows.data)) rows = rows.data;
      else if (Array.isArray(rows.current)) rows = rows.current;
      else if (Array.isArray(rows.beds)) rows = rows.beds;
      else return [];
    } else {
      return [];
    }
  }
  if (rows.length === 0) return [];

  // If already a 2D array of arrays, return as is
  if (Array.isArray(rows[0])) {
    return rows;
  }

  // Determine max column index across items
  let maxCol = 41;
  for (let i = 0; i < Math.min(rows.length, 100); i++) {
    const item = rows[i];
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const k of Object.keys(item)) {
        const m = k.match(/^Unnamed:\s*(\d+)$/i);
        if (m) {
          const idx = parseInt(m[1], 10);
          if (idx > maxCol) maxCol = idx;
        }
      }
    }
  }

  return rows.map((item: any) => {
    if (Array.isArray(item)) return item;
    if (item && typeof item === 'object') {
      const arr: any[] = new Array(maxCol + 1).fill('');

      // 1. Check Unnamed / RTDB keys
      if (item['No filters applied'] !== undefined && item['No filters applied'] !== null) {
        arr[0] = item['No filters applied'];
      }
      for (const [k, v] of Object.entries(item)) {
        const m = k.match(/^Unnamed:\s*(\d+)$/i);
        if (m) {
          const idx = parseInt(m[1], 10);
          arr[idx] = (v !== undefined && v !== null) ? v : '';
        }
      }

      // 2. Map standard named keys if positional keys were missing
      if (!arr[1] && (item.room || item.bed || item.Bed || item.Room)) {
        arr[1] = item.room || item.bed || item.Bed || item.Room || '';
      }
      if (!arr[2] && (item.mrn || item.MRN || item.id || item.patientBarcode)) {
        arr[2] = item.mrn || item.MRN || item.id || item.patientBarcode || '';
      }
      if (!arr[3] && (item.name || item.patient || item.Patient || item.englishFullName)) {
        arr[3] = item.name || item.patient || item.Patient || item.englishFullName || '';
      }
      if (!arr[0] && (item.date || item.admissionDate || item.AdmissionDate)) {
        arr[0] = item.date || item.admissionDate || item.AdmissionDate || '';
      }
      if (!arr[12] && (item.contractor || item.contractorName || item.ContractorName)) {
        arr[12] = item.contractor || item.contractorName || item.ContractorName || '';
      }
      if (!arr[22] && (item.doctor || item.physician || item.treatingPhysicianName || item.TreatingPhysicianName)) {
        arr[22] = item.doctor || item.physician || item.treatingPhysicianName || item.TreatingPhysicianName || '';
      }

      return arr;
    }
    return [];
  });
}

export function filterPatientData(rawData: any): PatientRow[] {
  if (!rawData) return [];
  const normalizedData = normalizeRowsArray(rawData);
  if (!normalizedData || normalizedData.length === 0) return [];

  // Detect header row location (skip up to 5 rows if headers match common column names)
  let startIdx = 3;
  for (let i = 0; i < Math.min(normalizedData.length, 5); i++) {
    const row = normalizedData[i];
    if (!row || !Array.isArray(row)) continue;
    const r0 = String(row[0] || "").toLowerCase().trim();
    const r1 = String(row[1] || "").toLowerCase().trim();
    const r3 = String(row[3] || "").toLowerCase().trim();
    const isHeaderRow =
      r0 === "admissiondate" ||
      r0 === "admission date" ||
      r0 === "تاريخ الدخول" ||
      r0.startsWith("admission") ||
      r1 === "bed#" ||
      r1 === "bed" ||
      r1 === "room" ||
      r1 === "room#" ||
      r1 === "غرفة" ||
      r1 === "الغرفة" ||
      r1 === "patient" ||
      r1 === "patient name" ||
      r1 === "المريض" ||
      r3 === "patient" ||
      r3 === "patient name" ||
      r3 === "المريض" ||
      r3 === "name" ||
      r3 === "اسم المريض";
    if (isHeaderRow) {
      startIdx = i + 1;
      break;
    }
  }

  const data = normalizedData.slice(startIdx);

  return data
    .map((row: any): PatientRow | null => {
      if (!row) return null;

      let rawRoom: any = "";
      let rawName: any = "";
      let rawDoctor: any = "";
      let rawPayment: any = "";
      let rawDate: any = "";
      let rawId: any = "";

      if (Array.isArray(row)) {
        // Detect layout:
        // - 40-col Power BI layout (row.length >= 35)
        // - 30-col Medical Director layout (row.length >= 15 && row.length < 35)
        // - 6-col Formatted Occupancy layout (row.length < 15)
        const is40Col = row.length >= 35;
        const is30Col = row.length >= 15 && row.length < 35;
        if (is40Col) {
          rawRoom = row[1];
          rawName = row[3];
          rawDoctor = row[22];
          rawPayment = row[12];
          rawDate = row[0];
          rawId = row[2];
        } else if (is30Col) {
          rawRoom = row[1];
          rawName = row[2];
          rawDoctor = row[14];
          rawPayment = row[6];
          rawDate = row[0];
          rawId = row[30] || "";
        } else {
          rawRoom = row[0];
          rawName = row[1];
          rawDoctor = row[2];
          rawPayment = row[3];
          rawDate = row[4];
          rawId = row[5];
        }
      } else if (row && typeof row === 'object') {
        const rObj = row as Record<string, any>;
        rawRoom = rObj.room || rObj.bed || rObj.Bed || rObj.Room || rObj['Unnamed: 1'] || '';
        rawName = rObj.name || rObj.patient || rObj.Patient || rObj['Unnamed: 3'] || '';
        rawDoctor = rObj.doctor || rObj.physician || rObj.treatingPhysicianName || rObj['Unnamed: 22'] || '';
        rawPayment = rObj.payment || rObj.contractor || rObj['Unnamed: 12'] || '';
        rawDate = rObj.date || rObj.admissionDate || rObj['No filters applied'] || rObj['Unnamed: 0'] || '';
        rawId = rObj.id || rObj.mrn || rObj.MRN || rObj['Unnamed: 2'] || '';
      } else {
        return null;
      }

      // Heuristic check: only swap if rawId has Arabic characters and rawName is a >=3-digit MRN (never swap a 1-2 digit Age into id)
      const cleanedCandidateMrn = String(rawName || '').trim().replace(/^0+/, '');
      if (
        /[\u0600-\u06FF]/.test(String(rawId || '')) &&
        ((/^\d+$/.test(cleanedCandidateMrn) && cleanedCandidateMrn.length >= 3) || !rawName)
      ) {
        const tmp = rawId;
        rawId = rawName;
        rawName = tmp;
      }

      const room = cleanRoomStr(String(rawRoom || "").trim());
      const name = String(rawName || "").trim();

      return {
        room,
        id: String(rawId || "").trim(),
        name,
        type: "",
        doctor: String(rawDoctor || "").trim(),
        payment: String(rawPayment || "").trim(),
        date: String(rawDate || "").trim(),
        notes: "",
      };
    })
    .filter((p): p is PatientRow => {
      if (!p || !p.room || !p.name) return false;
      const rowValues = [p.room, p.name, p.doctor, p.payment, p.date].filter(Boolean);
      const rowAsString = rowValues.join(" ").toLowerCase();
      const isExcluded = KEYWORDS_TO_EXCLUDE.some(kw => rowAsString.includes(kw));
      const lowRoom = p.room.toLowerCase();
      const lowName = p.name.toLowerCase();
      const isHeader =
        lowRoom === "bed" ||
        lowRoom === "room" ||
        p.room === "الغرفة" ||
        p.room === "غرفة" ||
        lowName === "patient" ||
        p.name === "المريض" ||
        lowName === "name" ||
        p.name === "اسم المريض";
      const isOR = isOperatingRoom(p.room);
      const isComp = isCompanionBed(p.room);
      return !isExcluded && !isHeader && !isOR && !isComp;
    });
}

export function extractDischargedPatients(oldData: PatientRow[], newData: PatientRow[]): PatientRow[] {
  // Find patients that are in oldData but NOT in newData (matching by exact name and room)
  // Or maybe just exact name is safer, as they might have moved rooms before discharging? Let's use name.
  // We'll normalize names to handle slight spacing issues
  const currentNames = new Set(newData.map(p => p.name.toLowerCase().trim()));
  
  return oldData.filter(oldP => !currentNames.has(oldP.name.toLowerCase().trim()));
}

// Static hospital rooms list cached once at module load
const STATIC_ALL_ROOMS: readonly string[] = Object.freeze([
  // 1st Floor (Day Case split beds + Premium South whole rooms)
  "102", "103", "106", "107",
  "101 - 1", "101 - 2",
  "104 - 1", "104 - 2",
  "105 - 1", "105 - 2",
  // Zone A (19 rooms: 301-319)
  ...Array.from({ length: 19 }, (_, i) => `3${String(i + 1).padStart(2, '0')}`),
  // Zone B (10 rooms: 320-329)
  ...Array.from({ length: 10 }, (_, i) => `3${i + 20}`),
  // Zone C (3 rooms: 330-332, all with A/B variants)
  "330 A", "330 B", "331 A", "331 B", "332 A", "332 B",
  // 4th Floor (22 rooms: 401-422, with 401-405 having A/B variants)
  ...Array.from({ length: 22 }, (_, i) => {
    const n = i + 1;
    const num = 400 + n;
    if (n <= 5) return [`${num} A`, `${num} B`];
    return [`${num}`];
  }).flat(),
  // ICU & VIP (15 ICU + 6 VIP)
  ...Array.from({ length: 15 }, (_, i) => `ICU ${i + 1}`),
  ...Array.from({ length: 6 }, (_, i) => `VIP ICU ${i + 1}`),
  // NICU (4 beds)
  ...Array.from({ length: 4 }, (_, i) => `NICU ${i + 1}`),
  // PICU (3 beds)
  ...Array.from({ length: 3 }, (_, i) => `PICU ${i + 1}`),
  // SICU (5 beds)
  ...Array.from({ length: 5 }, (_, i) => `SICU ${i + 1}`),
  // CCU (8 beds + 1 VIP CCU)
  ...Array.from({ length: 8 }, (_, i) => `CCU ${i + 1}`),
  "VIP CCU 1"
]);

const REGEX_ROOM_NUM = /\d+/;
const REGEX_AB_VARIANT = /^(33[0-2]|40[1-5])\s*([AB])$/;
const REGEX_AB_MATCH = /(33[0-2]|40[1-5])\s*[-/]?\s*([AB])/;
const REGEX_1ST_FLOOR = /(10[145])\s*[-A-B1-2]?\s*([1-2])/;

export function extractEmptyRooms(patients: PatientRow[]): string[] {
  const normalizeRoom = (roomStr: string) => {
    let r = roomStr.toUpperCase().trim();
    const numMatch = r.match(REGEX_ROOM_NUM);
    const num = numMatch ? numMatch[0] : "";
    
    if (r.includes("VIP CCU")) return `VIP CCU ${num}`;
    if (r.includes("VIP ICU") || r.includes("VIP ISOLATION") || (r.includes("VIP") && r.includes("ICU"))) return `VIP ICU ${num}`;
    if (r.includes("PICU")) return `PICU ${num}`;
    if (r.includes("NICU")) return `NICU ${num}`;
    if (r.includes("SICU")) return `SICU ${num}`;
    if (r.includes("CCU")) return `CCU ${num}`;
    if (r.includes("ICU")) return `ICU ${num}`;
    if (r.includes("VIP")) return `VIP ICU ${num}`; // Fallback for plain "VIP"
    
    // Check for 330-331 and 401-405 A/B variants
    const abMatch = r.match(REGEX_AB_MATCH);
    if (abMatch) return `${abMatch[1]} ${abMatch[2]}`;

    // For 101, 104, 105 A/B or -1/-2 variants
    const firstFloorMatch = r.match(REGEX_1ST_FLOOR);
    if (firstFloorMatch) {
      return `${firstFloorMatch[1]} - ${firstFloorMatch[2]}`;
    }

    // Strip suffixes completely for 102, 103, 106, 107
    if (num === "102" || num === "103" || num === "106" || num === "107") {
      return num;
    }

    return num;
  };

  // Extract the normalized occupied room identifiers from the patient list
  const occupiedIdentifiers = new Set(
    patients.map(p => normalizeRoom(p.room)).filter(Boolean)
  );

  const vacantRoomsRaw: string[] = [];

  STATIC_ALL_ROOMS.forEach(room => {
    const match = room.match(REGEX_AB_VARIANT);
    if (match) {
      const base = match[1];
      const variant = match[2];
      
      const isBaseOccupied = occupiedIdentifiers.has(base);
      const isAOccupied = occupiedIdentifiers.has(`${base} A`);
      const isBOccupied = occupiedIdentifiers.has(`${base} B`);
      
      if (!isBaseOccupied) {
        if (variant === 'A' && !isAOccupied) {
          vacantRoomsRaw.push(room);
        } else if (variant === 'B' && !isBOccupied) {
          vacantRoomsRaw.push(room);
        }
      }
    } else {
      const identifier = normalizeRoom(room);
      if (!occupiedIdentifiers.has(identifier)) {
        vacantRoomsRaw.push(room);
      }
    }
  });

  // Group 401-405 A/B rooms if both are empty
  const emptyRoomsSet = new Set(vacantRoomsRaw);
  const finalists: string[] = [];
  const processedBases = new Set<string>();

  vacantRoomsRaw.forEach(room => {
    const match = room.match(REGEX_AB_VARIANT);
    if (match) {
      const base = match[1];
      if (emptyRoomsSet.has(`${base} A`) && emptyRoomsSet.has(`${base} B`)) {
        if (!processedBases.has(base)) {
          finalists.push(base);
          processedBases.add(base);
        }
      } else {
        finalists.push(room);
      }
    } else {
      finalists.push(room);
    }
  });

  return finalists;
}

export function countTodaysEntries(patients: PatientRow[]): number {
  const today = new Date();
  const year = today.getFullYear();
  const shortYear = year % 100;
  const month = today.getMonth() + 1;
  const day = today.getDate();
  
  const paddedMonth = month.toString().padStart(2, '0');
  const paddedDay = day.toString().padStart(2, '0');

  const possibleFormats = [
    `${month}/${day}/${year}`,
    `${month}/${day}/${shortYear}`,
    `${paddedMonth}/${paddedDay}/${year}`,
    `${paddedMonth}/${paddedDay}/${shortYear}`,
    `${day}/${month}/${year}`,
    `${day}/${month}/${shortYear}`,
    `${paddedDay}/${paddedMonth}/${year}`,
    `${paddedDay}/${paddedMonth}/${shortYear}`,
    `${year}-${paddedMonth}-${paddedDay}`
  ];

  return patients.filter(p => {
    const d = p.date.trim().toLowerCase();
    if (!d) return false;

    if (d.includes('اليوم')) return true;

    if (possibleFormats.some(f => d.includes(f))) return true;

    try {
      const parsedTime = Date.parse(d);
      if (!isNaN(parsedTime)) {
        const parsedDate = new Date(parsedTime);
        if (
          parsedDate.getFullYear() === year &&
          parsedDate.getMonth() === today.getMonth() &&
          parsedDate.getDate() === day
        ) {
          return true;
        }
      }
    } catch(e) {}
    
    return false;
  }).length;
}

function getRoomRank(room: string): number {
  const r = room.toUpperCase();
  if (r.includes("PICU")) return 6;
  if (r.includes("NICU")) return 5;
  if (r.includes("CCU")) return 4;
  if (r.includes("SICU")) return 3;
  if (r.includes("VIP") || r.includes("VIP ISOLATION")) return 2;
  if (r.includes("ICU")) return 1;
  return 10;
}

export function sortPatients(patients: PatientRow[]): PatientRow[] {
  return [...patients].sort((a, b) => {
    const rankA = getRoomRank(a.room);
    const rankB = getRoomRank(b.room);
    
    if (rankA !== rankB) return rankA - rankB;

    const numA = parseInt(a.room.match(/\d+/)?.at(0) || "0");
    const numB = parseInt(b.room.match(/\d+/)?.at(0) || "0");
    
    if (numA !== numB) return numA - numB;

    return a.room.localeCompare(b.room);
  });
}

export function getGroup(room: string): string {
  const roomStr = room.trim().toUpperCase();
  const roomNum = parseInt(roomStr.match(/\d+/)?.at(0) || "0");

  if (roomStr.includes("PICU")) return "PEDIATRIC INTENSIVE CARE (PICU)";
  if (roomStr.includes("NICU")) return "NEONATAL INTENSIVE CARE (NICU)";
  if (roomStr.includes("CCU")) return "CORONARY CARE UNIT (CCU)";
  if (roomStr.includes("SICU")) return "SURGICAL INTENSIVE CARE (SICU)";
  if (roomStr.includes("VIP CCU")) return "VIP CCU";
  if (roomStr.includes("VIP") || roomStr.includes("VIP ISOLATION")) return "VIP ICU";
  if (roomStr.includes("ICU")) return "INTENSIVE CARE UNIT (ICU)";
  if (roomNum === 108) return "EXCLUDED UNITS";
  if (roomNum >= 101 && roomNum <= 108) return "STATION 1 (ROOMS 101-108)";
  if (roomNum >= 301 && roomNum <= 319) return "ZONE A (ROOMS 301-319)";
  if (roomNum >= 320 && roomNum <= 329) return "ZONE B (ROOMS 320-329)";
  if (roomNum >= 330 && roomNum <= 332) return "ZONE C (ROOMS 330-332)";
  if (roomNum >= 401 && roomNum <= 422) return "4TH FLOOR (ROOMS 401-422)";
  return "OTHER UNITS";
}

export interface ZoneStats {
  name: string;
  occupied: number;
  total: number;
}

export function calculateStats(patients: PatientRow[]): ZoneStats[] {
  const zones: Record<string, { occupied: number; total: number }> = {
    "1st Floor": { occupied: 0, total: 7 },
    "Zone A": { occupied: 0, total: 19 },
    "Zone B": { occupied: 0, total: 10 },
    "Zone C": { occupied: 0, total: 6 }, // 330 A/B (2) + 331 A/B (2) + 332 A/B (2) = 6 total beds
    "4th Floor": { occupied: 0, total: 27 },
    "ICU & VIP": { occupied: 0, total: 21 }, // 15 ICU + 6 VIP
    "NICU": { occupied: 0, total: 4 },
    "PICU": { occupied: 0, total: 3 },
    "SICU": { occupied: 0, total: 5 },
    "CCU": { occupied: 0, total: 9 }, // 8 CCU + 1 VIP CCU
  };

  patients.forEach(p => {
    const g = getGroup(p.room);
    if (g.includes("101-108")) zones["1st Floor"].occupied++;
    else if (g.includes("301-319")) zones["Zone A"].occupied++;
    else if (g.includes("320-329")) zones["Zone B"].occupied++;
    else if (g.includes("330-332")) zones["Zone C"].occupied++;
    else if (g.includes("401-422")) zones["4th Floor"].occupied++;
    else if (g.includes("INTENSIVE CARE UNIT") || g.includes("VIP ICU")) zones["ICU & VIP"].occupied++;
    else if (g.includes("NEONATAL")) zones["NICU"].occupied++;
    else if (g.includes("PEDIATRIC")) zones["PICU"].occupied++;
    else if (g.includes("SURGICAL")) zones["SICU"].occupied++;
    else if (g.includes("CORONARY") || g === "VIP CCU") zones["CCU"].occupied++;
  });

  return Object.entries(zones).map(([name, stats]) => ({
    name,
    ...stats
  }));
}

export const CLOSED_UNIT_ZONES = ["ICU & VIP", "NICU", "PICU", "SICU", "CCU"];

export function excludeNonStatRooms(patients: PatientRow[]): PatientRow[] {
  return patients.filter(p => {
    const num = parseInt(p.room.trim().toUpperCase().match(/\d+/)?.at(0) || "0", 10);
    return num !== 108;
  });
}

export interface OccupancyCensusResult {
  inpatientOccupied: number;
  inpatientCapacity: number;
  totalOccupied: number;
  totalCapacity: number;
  zones: ZoneStats[];
}

export function computeOccupancyCensus(rawRows: any[][]): OccupancyCensusResult {
  const filtered = filterPatientData(rawRows);
  const activePatients = excludeNonStatRooms(filtered);
  const zones = calculateStats(activePatients);

  const totalOccupied = activePatients.length;
  const totalCapacity = zones.reduce((acc, s) => acc + s.total, 0);

  const inpatientWards = zones.filter(s => !CLOSED_UNIT_ZONES.includes(s.name));
  const inpatientOccupied = inpatientWards.reduce((acc, s) => acc + s.occupied, 0);
  const inpatientCapacity = inpatientWards.reduce((acc, s) => acc + s.total, 0);

  return {
    inpatientOccupied,
    inpatientCapacity,
    totalOccupied,
    totalCapacity,
    zones
  };
}

export function isCashPayment(payment: string): boolean {
  if (!payment) return false;
  const p = payment.toString().toLowerCase().trim();
  return p.includes('cash') || p.includes('كاش') || p.includes('نقد');
}

const REGEX_TITLES = /^(د\/|د\.|دكتور\/|دكتور|استاذ\/|أستاذ\/|السيد\/|السيد|السيدة\/|السيدة|م\/|مهندس\/|baby\s+of|baby|طفل|طفلة|ابن|ابنة|مولود|مولودة|twin\s*\d*)\s+/gi;
const REGEX_DIACRITICS = /[\u064B-\u065F\u0670]/g;
const REGEX_ALEF = /[أإآٱ]/g;
const REGEX_TAA = /ة/g;
const REGEX_YAA = /ى/g;
const REGEX_ABD = /\bعبد\s+/g;
const REGEX_ABU = /\bابو\s+/g;
const REGEX_UMM = /\bام\s+/g;
const REGEX_AL = /\bال([^\s]{3,})/g;
const REGEX_NON_ALPHANUM_ARABIC = /[^a-z0-9\u0600-\u06FF\s]/g;

export function normalizeArabicName(name: string): string {
  if (!name) return "";
  let n = name.trim().toLowerCase();
  
  // Remove titles & honorifics
  n = n.replace(REGEX_TITLES, "");

  // Remove diacritics
  n = n.replace(REGEX_DIACRITICS, "");
  // Normalize alef variations
  n = n.replace(REGEX_ALEF, "ا");
  // Normalize taa marbuta
  n = n.replace(REGEX_TAA, "ه");
  // Normalize yaa
  n = n.replace(REGEX_YAA, "ي");
  // Normalize common compound names
  n = n.replace(REGEX_ABD, "عبد");
  n = n.replace(REGEX_ABU, "ابو");
  n = n.replace(REGEX_UMM, "ام");
  // Normalize alif-lam prefix for common names (e.g. السيد -> سيد)
  n = n.replace(REGEX_AL, "$1");
  // Remove special characters, symbols, and extra spaces
  n = n.replace(REGEX_NON_ALPHANUM_ARABIC, " ");
  return n.replace(REGEX_SPACES, " ").trim();
}

export function getNormalizedWords(name: string): string[] {
  const norm = normalizeArabicName(name);
  if (!norm) return [];
  return norm.split(" ").filter(w => w.length > 1);
}

export function isClientNameMatch(nameA: string, nameB: string): boolean {
  if (!nameA || !nameB) return false;
  const nA = nameA.toLowerCase().trim();
  const nB = nameB.toLowerCase().trim();
  const isPascalA = nA.includes("باسكال") || nA.includes("pascal");
  const isJeaneldieA = nA.includes("jeaneldie") || nA.includes("nzola") || nA.includes("mpaka");
  const isPascalB = nB.includes("باسكال") || nB.includes("pascal");
  const isJeaneldieB = nB.includes("jeaneldie") || nB.includes("nzola") || nB.includes("mpaka");
  if ((isPascalA && isJeaneldieB) || (isJeaneldieA && isPascalB)) {
    return true;
  }

  const normA = normalizeArabicName(nameA);
  const normB = normalizeArabicName(nameB);
  if (normA === normB) return true;
  
  const wordsA = getNormalizedWords(nameA);
  const wordsB = getNormalizedWords(nameB);
  
  if (wordsA.length === 0 || wordsB.length === 0) return false;

  // First given name MUST match!
  if (wordsA[0] !== wordsB[0]) {
    return false;
  }

  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  const common = [...setA].filter(w => setB.has(w));
  const minSize = Math.min(setA.size, setB.size);

  if (minSize >= 3) {
    if (wordsA[0] === wordsB[0] && wordsA[1] === wordsB[1] && common.length >= 2) return true;
    return common.length >= 3 || (common.length / minSize) >= 0.7;
  } else if (minSize === 2) {
    return (wordsA[0] === wordsB[0] && wordsA[1] === wordsB[1]) || common.length >= 2 || normA === normB;
  }

  return normA === normB;
}

export function isPatientOnORList(patient: { name: string; mrn?: string }, orList: any[]): boolean {
  if (!patient || !orList || orList.length === 0) return false;
  const pMrn = String(patient.mrn || "").trim().replace(/^0+/, "");
  
  return orList.some(orPt => {
    const orMrn = String(orPt.mrn || "").trim().replace(/^0+/, "");
    if (pMrn && orMrn && pMrn.length >= 3 && orMrn.length >= 3) {
      if (pMrn === orMrn) return true;
    }
    return isClientNameMatch(patient.name, orPt.patientName || orPt.name || "");
  });
}


export function getAccommodationCategory(roomStr: string): string {
  if (!roomStr) return "غير مصنف";
  
  let r = roomStr.toUpperCase()
    .replace(/ROOM/g, "")
    .replace(/BED/g, "")
    .replace(/الغرفة/g, "")
    .replace(/غرفة/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // 3rd floor flexible suites (330 to 332)
  // 330 A -> مميز شمالي | 330 B -> أولي عاديه | 330 whole -> رويال سويت
  if (r.match(/^330\s*[-/]?\s*A$/)) {
    return "مميز شمالي";
  }
  if (r.match(/^330\s*[-/]?\s*B$/)) {
    return "أولي عاديه";
  }
  if (r === "330") {
    return "رويال سويت";
  }
  // 331 A/B, 332 A/B -> مميز شمالي | 331, 332 whole -> امبريال سويت
  if (r.match(/^33[12]\s*[-/]?\s*[AB]$/)) {
    return "مميز شمالي";
  }
  if (r === "331" || r === "332") {
    return "امبريال سويت";
  }

  // Specific override for rooms 101-107
  const match10 = r.match(/^10([1-7])(?:\s*-\s*([12]))?$/);
  if (match10) {
    const x = match10[1]; // "1", "2", "3", "4", "5", "6", "7"
    if (x === "1" || x === "4" || x === "5") {
      return "Day Case";
    }
    if (x === "2" || x === "3" || x === "6" || x === "7") {
      return "مميز جنوبي";
    }
  }

  const specMatch = r.match(/\d+/);
  if (specMatch) {
    const num = specMatch[0];
    if (num === "101" || num === "104" || num === "105") {
      return "Day Case";
    }
    if (num === "102" || num === "103" || num === "106" || num === "107") {
      return "مميز جنوبي";
    }
  }

  // Day case beds on the first floor
  if (r.match(/^10[1-7]\s*-\s*[12]$/) || r.includes("DAYCASE") || r.includes("DAY CASE")) {
    return "Day Case";
  }

  // 4th floor flexible suites (401 to 405)
  // 401 A -> مميز شمالي | 401 B -> أولي عاديه | 401 whole -> رويال سويت
  if (r.match(/^401\s*[-/]?\s*A$/)) {
    return "مميز شمالي";
  }
  if (r.match(/^401\s*[-/]?\s*B$/)) {
    return "أولي عاديه";
  }
  if (r === "401") {
    return "رويال سويت";
  }
  // 402 A/B, 403 A/B, 404 A/B -> مميز شمالي | 402, 403, 404 whole -> امبريال سويت
  if (r.match(/^40[2-4]\s*[-/]?\s*[AB]$/)) {
    return "مميز شمالي";
  }
  if (r === "402" || r === "403" || r === "404") {
    return "امبريال سويت";
  }
  // 405 A, 405 B -> أولي عاديه | 405 whole -> رويال سويت
  if (r.match(/^405\s*[-/]?\s*[AB]$/)) {
    return "أولي عاديه";
  }
  if (r === "405") {
    return "رويال سويت";
  }

  const premiumNorth = ["301", "302", "303", "304", "305"];
  const premiumSouth = [
    "102", "103", "106", "107",
    "314", "315", "316", "317", "320", "321", "322", "323", "324", "325", "326", "327", 
    "415", "416", "417", "418", "419", "420", "421", "422"
  ];
  const firstClass = ["307 INTERMEDIATE CARE", "307", "308", "318", "319", "328", "329", "406", "407", "409", "410", "411"];
  const juniorSuite = ["309", "310", "311", "312", "313", "412", "413", "414"];
  const royalSuite = ["408"];
  const panorama = ["306"];

  if (premiumNorth.some(x => r === x || r.startsWith(x + " ") || r.endsWith(" " + x))) {
    return "مميز شمالي";
  }
  if (premiumSouth.some(x => r === x || r.startsWith(x + " ") || r.endsWith(" " + x))) {
    return "مميز جنوبي";
  }
  if (firstClass.some(x => r === x || r.includes(x) || r.startsWith(x) || r.startsWith("307"))) {
    return "أولي عاديه";
  }
  if (juniorSuite.some(x => r === x || r.startsWith(x + " ") || r.endsWith(" " + x))) {
    return "جونيور سويت";
  }
  if (royalSuite.some(x => r === x || r.startsWith(x + " ") || r.endsWith(" " + x))) {
    return "رويال سويت";
  }
  if (panorama.some(x => r === x || r.startsWith(x + " ") || r.endsWith(" " + x))) {
    return "بانوراما";
  }

  const numMatch = r.match(/\d+/);
  if (numMatch) {
    const num = numMatch[0];
    if (["101", "104", "105"].includes(num)) return "Day Case";
    if (["102", "103", "106", "107"].includes(num)) return "مميز جنوبي";
    if (["301", "302", "303", "304", "305"].includes(num)) return "مميز شمالي";
    if (["314", "315", "316", "317", "320", "321", "322", "323", "324", "325", "326", "327"].includes(num)) return "مميز جنوبي";
    if (["415", "416", "417", "418", "419", "420", "421", "422"].includes(num)) return "مميز جنوبي";
    if (["307", "308", "318", "319", "328", "329", "406", "407", "409", "410", "411"].includes(num)) return "أولي عاديه";
    if (["309", "310", "311", "312", "313", "412", "413", "414"].includes(num)) return "جونيور سويت";
    if (["331", "332", "402", "403", "404"].includes(num)) return "امبريال سويت";
    if (["330", "401", "405", "408"].includes(num)) return "رويال سويت";
    if (num === "306") return "بانوراما";
  }

  return "غير مصنف";
}

