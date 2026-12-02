import {
  isNameMatch,
  isWholeNameMatch,
  isMRNMatch,
  isPhysicianMatch,
  isPatientFirstNameMatch,
  isOperatingRoom,
  isNonInpatientRoomForOR,
  isValidRealMrn,
  hasConflictingRealMrns,
  isOrXRoom,
  cleanRoomStr,
  normalizeRoom,
  getAccommodationCategory,
  normalizeArabicName,
  isPrivateCreditCase
} from './nameUtils.js';
import { getOccupancyRows, getOccupancyRowsUnfiltered } from './occupancyLogic.js';

export function classifyInOutFallback(p: any): 'IN' | 'OUT' {
  if (!p) return 'OUT';
  const vt = String(p.vt || "").toUpperCase().trim();
  const column3 = String(p.column3 || "").toUpperCase().trim();
  const flClassName = String(p.flClassName || "").toUpperCase().trim();
  const postC = String(p.postC || "").toUpperCase().trim();
  const orRoom = String(p.orRoom || p.room || "").toUpperCase().trim();

  // Hospital ward accommodation classes (319, 325, 401-B, اولي عاديه, اولي مميزه, جناح, حسب التعاقد, حسب المريض, etc.)
  const isHospitalClass = 
    /\b\d{3}\b/.test(flClassName) || 
    flClassName.includes("اولي") || 
    flClassName.includes("أولي") || 
    flClassName.includes("مميز") || 
    flClassName.includes("جناح") || 
    flClassName.includes("حسب التعاقد") || 
    flClassName.includes("حسب المريض") ||
    flClassName.includes("درجة") ||
    flClassName.includes("درجه") ||
    flClassName.includes("عادية") ||
    flClassName.includes("عاديه") ||
    flClassName.includes("شمالي") ||
    flClassName.includes("جنوبي") ||
    flClassName.includes("HC") ||
    flClassName.includes("IP") ||
    flClassName.includes("IN") ||
    flClassName.includes("PRIVATECREDIT") ||
    flClassName.includes("CREDIT");

  if (isHospitalClass) {
    return 'IN';
  }

  // Scheduled in an Operating Room suite (OR - 1 to OR - 8)
  if (isOperatingRoom(orRoom) || /^OR\s*[-]?\s*\d+/i.test(orRoom) || orRoom.includes("OR")) {
    return 'IN';
  }

  // Explicit Hospital Case/Inpatient checking (HC, Inpatient, PrivateCredit)
  if (vt === "HC" || vt.includes("HOSPITAL") || vt === "INPATIENT" || vt === "PRIVATECREDIT" || column3.includes("INSURED") || column3.includes("HC") || column3.includes("IN")) {
    return 'IN';
  }

  // Check if post-operative care requires critical care (ICU/SICU) overnight stay
  const upperPostC = postC.toUpperCase();
  if (upperPostC.includes("ICU") || upperPostC.includes("SICU") || upperPostC.includes("CCU") || upperPostC.includes("NICU")) {
    return 'IN';
  }

  // Explicit Day Case/Outpatient checking (DC, DayCase, Outpatient, etc.) only if not in OR suite or hospital class
  if (vt === "DC" || vt.includes("DAY") || vt.includes("DAYCASE") || vt.includes("OUT")) {
    return 'OUT';
  }

  return 'IN';
}

export function findOccupancyPatient(
  pName: string,
  occRows: any[][],
  isTaggedOut: boolean = false,
  mrn?: string,
  surgeonName?: string,
  patientRoomRegistry?: Record<string, any>
) {
  const searchName = String(pName || "").trim();
  const searchMRN = String(mrn || "").trim().replace(/^0+/, "");
  const searchSurgeonName = String(surgeonName || "").trim();
  if (!searchName && !searchMRN) return null;

  // 1. First check patientRoomRegistry if available
  if (patientRoomRegistry) {
    if (isValidRealMrn(searchMRN)) {
      for (const key in patientRoomRegistry) {
        const item = patientRoomRegistry[key];
        const itemMrn = String(item.mrn || "").trim().replace(/^0+/, "");
        const itemRoom = item.lastRoom || item.room || '';
        if (isValidRealMrn(itemMrn) && isMRNMatch(searchMRN, itemMrn) && !isNonInpatientRoomForOR(itemRoom)) {
          return {
            room: itemRoom,
            patientName: item.name || searchName,
            physician: item.physician || '',
            contractor: item.contractor || '',
            admissionDate: item.date || '',
            mrn: itemMrn
          };
        }
      }
    }
    if (searchName) {
      for (const key in patientRoomRegistry) {
        const item = patientRoomRegistry[key];
        const itemName = item.name || key;
        const itemRoom = item.lastRoom || item.room || '';
        if (isNonInpatientRoomForOR(itemRoom)) continue;
        if (hasConflictingRealMrns(searchMRN, item.mrn)) continue;
        if (isNameMatch(searchName, itemName) || isWholeNameMatch(searchName, itemName, isTaggedOut)) {
          return {
            room: itemRoom,
            patientName: itemName,
            physician: item.physician || '',
            contractor: item.contractor || '',
            admissionDate: item.date || '',
            mrn: item.mrn || ''
          };
        }
      }
    }
  }

  if (!occRows || occRows.length === 0) return null;
  const rows = occRows.slice(3);

  const buildMatch = (row: any[]) => ({
    room: String(row[0] || "").trim(),
    patientName: String(row[1] || "").trim(),
    physician: String(row[2] || "").trim(),
    contractor: String(row[3] || "").trim(),
    admissionDate: String(row[4] || "").trim(),
    mrn: String(row[5] || "").trim()
  });

  // 2. Highest priority: Exact valid real MRN match (skipping non-inpatient rooms)
  if (isValidRealMrn(searchMRN)) {
    for (const row of rows) {
      const roomStr = String(row[0] || "").trim();
      if (isNonInpatientRoomForOR(roomStr)) continue;

      const occMRN = String(row[5] || "").trim().replace(/^0+/, "");
      const occName = String(row[1] || "").trim();
      if (isValidRealMrn(occMRN) && isMRNMatch(searchMRN, occMRN)) {
        if (!searchName || isNameMatch(searchName, occName) || isWholeNameMatch(searchName, occName, isTaggedOut) || isPatientFirstNameMatch(searchName, occName)) {
          return buildMatch(row);
        }
      }
    }
  }

  // 3. Exact normalized full-name match (skipping non-inpatient rooms and conflicting real MRNs)
  if (searchName) {
    const normSearchName = normalizeArabicName(searchName);
    for (const row of rows) {
      const roomStr = String(row[0] || "").trim();
      if (isNonInpatientRoomForOR(roomStr)) continue;

      const occMRN = String(row[5] || "").trim();
      if (hasConflictingRealMrns(searchMRN, occMRN)) continue;

      const occName = String(row[1] || "").trim();
      if (normSearchName && normSearchName === normalizeArabicName(occName)) {
        return buildMatch(row);
      }
    }
  }

  // 4. Strong fuzzy / whole-name match (skipping non-inpatient rooms and conflicting real MRNs)
  if (searchName) {
    for (const row of rows) {
      const roomStr = String(row[0] || "").trim();
      if (isNonInpatientRoomForOR(roomStr)) continue;

      const occMRN = String(row[5] || "").trim();
      if (hasConflictingRealMrns(searchMRN, occMRN)) continue;

      const occName = String(row[1] || "").trim();
      if (isNameMatch(searchName, occName) || isWholeNameMatch(searchName, occName, isTaggedOut)) {
        return buildMatch(row);
      }
    }
  }

  // 5. Fallback: Physician + Patient Name Match (skipping non-inpatient rooms and conflicting real MRNs)
  if (searchName && searchSurgeonName) {
    for (const row of rows) {
      const roomStr = String(row[0] || "").trim();
      if (isNonInpatientRoomForOR(roomStr)) continue;

      const occMRN = String(row[5] || "").trim();
      if (hasConflictingRealMrns(searchMRN, occMRN)) continue;

      const occName = String(row[1] || "").trim();
      const occPhysician = String(row[2] || "").trim();
      if (isPhysicianMatch(searchSurgeonName, occPhysician) && isNameMatch(searchName, occName)) {
        return buildMatch(row);
      }
    }
  }

  return null;
}

export function findAdmittedRoomForInPatient(
  pName: string,
  occRows: any[][],
  mrn?: string,
  surgeonName?: string,
  patientRoomRegistry?: Record<string, any>
): string {
  const occPatient = findOccupancyPatient(pName, occRows, false, mrn, surgeonName, patientRoomRegistry);
  if (occPatient && occPatient.room) {
    return occPatient.room;
  }
  return "Not Found in Occupancy Sheet / غير موجود بشيت الإشغال";
}

export function getEnrichedOrListForStats(
  orList: any[],
  occRows: any[][],
  cumulativeDischarged: any[] = [],
  patientRoomRegistry?: Record<string, any>
): any[] {
  if (!orList || orList.length === 0) return [];

  return orList.map(p => {
    const vt = String(p.vt || "").toUpperCase().trim();
    const column3 = String(p.column3 || "").toUpperCase().trim();
    const flClassName = String(p.flClassName || "").toUpperCase().trim();
    const postC = String(p.postC || "").toUpperCase().trim();

    const isTaggedOut = vt === "DC" || vt.includes("OUT") || vt.includes("DAY") || vt.includes("DAYCASE") ||
                        column3.includes("OUT") || column3.includes("DC") || 
                        flClassName.includes("OUT") || flClassName.includes("DAY") || flClassName.includes("DAYCASE") ||
                        postC.includes("OUT") || postC.includes("DC");

    const occPatient = findOccupancyPatient(p.patientName, occRows, isTaggedOut, p.mrn, p.surgeonName, patientRoomRegistry);
    
    const pMrn = String(p.mrn || "").trim().replace(/^0+/, "");
    const matchingDischargedObj = (cumulativeDischarged || []).find(discPt => {
      const discRoom = String(discPt.room || discPt.colB || "");
      if (isNonInpatientRoomForOR(discRoom) || discRoom.includes("غسيل")) return false;
      const discMrn = String(discPt.id || discPt.mrn || "").trim().replace(/^0+/, "");
      if (hasConflictingRealMrns(pMrn, discMrn)) return false;
      const matchByMrn = isValidRealMrn(pMrn) && isValidRealMrn(discMrn) && isMRNMatch(pMrn, discMrn);
      const matchByName = isWholeNameMatch(p.patientName, discPt.name || "", isTaggedOut);
      return matchByMrn || matchByName;
    });

    const isDischarged = !!matchingDischargedObj;
    const fallbackStatus = classifyInOutFallback(p);
    const isAdmitted = !!occPatient || isDischarged || (fallbackStatus === 'IN');

    const dischargedFromRoom = matchingDischargedObj ? (matchingDischargedObj.room || matchingDischargedObj.lastRoom || '') : '';
    const dischargeStatusText = isDischarged
      ? `Discharged (Room ${dischargedFromRoom}) / تم الخروج (غرفة ${dischargedFromRoom})`
      : 'Discharged / تم الخروج';

    return {
      ...p,
      patientName: p.patientName,
      realStatus: isAdmitted ? 'IN' : 'OUT',
      isDischarged,
      dischargedFromRoom,
      dischargeStatus: isDischarged ? dischargeStatusText : (occPatient ? 'Currently Admitted / منوم حالياً' : 'Not Admitted / غير منوم'),
      listType: 'on-list',
      admissionDate: occPatient ? occPatient.admissionDate : (matchingDischargedObj ? (matchingDischargedObj.date || matchingDischargedObj.admissionDate || '') : '')
    };
  });
}

export function getOverListPatients(data: any[][] | null, orList: any[]): any[] {
  if (!data || !Array.isArray(data)) return [];

  const unfilteredRows = getOccupancyRowsUnfiltered(data);
  if (unfilteredRows.length <= 3) return [];

  const overListPatients: any[] = [];
  const orListClean = (orList || []).map(p => ({
    name: normalizeArabicName(p.patientName || ""),
    mrn: String(p.mrn || "").trim().replace(/^0+/, "")
  }));

  unfilteredRows.slice(3).forEach((row, idx) => {
    const rawRoom = String(row[0] || "").trim();
    const patientName = String(row[1] || "").trim();
    const physician = String(row[2] || "").trim();
    const contractor = String(row[3] || "").trim();
    const admDate = String(row[4] || "").trim();
    const mrn = String(row[5] || "").trim().replace(/^0+/, "");

    if (isOrXRoom(rawRoom) && patientName) {
      const normName = normalizeArabicName(patientName);
      const isFoundInORList = orListClean.some(orP => {
        if (mrn && orP.mrn && mrn === orP.mrn) return true;
        return isNameMatch(patientName, orP.name) || (normName && normName === orP.name);
      });

      if (!isFoundInORList) {
        overListPatients.push({
          id: `over-list-${idx}-${Date.now()}`,
          patientName,
          mrn,
          room: rawRoom,
          orRoom: rawRoom,
          physician,
          surgeonName: physician,
          contractor,
          contractorName: contractor,
          admissionDate: admDate,
          realStatus: 'IN',
          listType: 'over-list',
          notes: 'Present in OR Room in Occupancy sheet but absent from OR list schedule'
        });
      }
    }
  });

  return overListPatients;
}

export function getAvailableVacantRooms(occRows: any[][]): { [key: string]: string[] } {
  const occupiedRooms = new Set<string>();
  if (occRows && occRows.length > 3) {
    occRows.slice(3).forEach(row => {
      const roomStr = String(row[0] || "").trim();
      const norm = normalizeRoom(roomStr);
      if (norm) {
        occupiedRooms.add(norm);
      }
    });
  }

  const MENTIONED_ROOMS = [
    "102", "103", "106", "107",
    "301", "302", "303", "304", "305",
    "330 A", "330 B", "331 A", "331 B", "332 A", "332 B",
    "401 A", "401 B", "402 A", "402 B", "403 A", "403 B", "404 A", "404 B", "405 A", "405 B",
    "314", "315", "316", "317", "320", "321", "322", "323", "324", "325", "326", "327",
    "415", "416", "417", "418", "419", "420", "421", "422",
    "307", "308", "318", "319", "328", "329", "406", "407", "409", "410", "411",
    "309", "310", "311", "312", "313", "412", "413", "414",
    "408"
  ];

  const vacantRoomsRaw: string[] = [];

  MENTIONED_ROOMS.forEach(room => {
    if (room === "108") return;

    const match = room.match(/^(33[0-2]|40[1-5])\s*([AB])$/);
    if (match) {
      const base = match[1];
      const variant = match[2];
      
      const isBaseOccupied = occupiedRooms.has(base);
      const isAOccupied = occupiedRooms.has(`${base}A`) || occupiedRooms.has(`${base} A`);
      const isBOccupied = occupiedRooms.has(`${base}B`) || occupiedRooms.has(`${base} B`);
      
      if (!isBaseOccupied) {
        if (variant === 'A' && !isAOccupied) {
          vacantRoomsRaw.push(room);
        } else if (variant === 'B' && !isBOccupied) {
          vacantRoomsRaw.push(room);
        }
      }
    } else {
      const norm = normalizeRoom(room);
      if (norm === "108" || norm === "306") return;
      if (!occupiedRooms.has(norm)) {
        vacantRoomsRaw.push(room);
      }
    }
  });

  const emptyRoomsSet = new Set(vacantRoomsRaw);
  const vacantRooms: string[] = [];
  const processedBases = new Set<string>();

  vacantRoomsRaw.forEach(room => {
    const match = room.match(/^(33[0-2]|40[1-5])\s*([AB])$/);
    if (match) {
      const base = match[1];
      if ((emptyRoomsSet.has(`${base} A`) || emptyRoomsSet.has(`${base}A`)) &&
          (emptyRoomsSet.has(`${base} B`) || emptyRoomsSet.has(`${base}B`))) {
        if (!processedBases.has(base)) {
          vacantRooms.push(base);
          processedBases.add(base);
        }
      } else {
        vacantRooms.push(room);
      }
    } else {
      vacantRooms.push(room);
    }
  });

  const groupedVacant: { [key: string]: string[] } = {
    "Day Case": [],
    "اقتصادي": [],
    "أولي عاديه": [],
    "مميز جنوبي": [],
    "مميز شمالي": [],
    "جونيور سويت": [],
    "امبريال سويت": [],
    "رويال سويت": [],
    "بانوراما": []
  };

  vacantRooms.forEach(r => {
    const cat = getAccommodationCategory(r);
    if (groupedVacant[cat]) {
      groupedVacant[cat].push(r);
    } else {
      if (!groupedVacant["أخرى"]) groupedVacant["أخرى"] = [];
      groupedVacant["أخرى"].push(r);
    }
  });

  return groupedVacant;
}

export function isDoctorCase(p: any): boolean {
  if (!p) return false;

  // 1. Private Credit is always treated as Doctor Case (DC)
  if (isPrivateCreditCase(p)) return true;

  // 2. Paid by Doctor / Physician
  const paidBy = String(p.paidBy || p.payment || "").toLowerCase().trim();
  if (
    paidBy.includes("طبيب") || 
    paidBy.includes("دكتور") || 
    paidBy.includes("doctor") || 
    paidBy.includes("physician")
  ) {
    return true;
  }

  // 3. Visit Type (VT) explicitly tagged as DC / Doctor / Day Case
  const vt = String(p.vt || "").toUpperCase().trim();
  if (
    vt === "DC" || 
    /\bDC\b/.test(vt) || 
    vt.includes("DOCTOR") || 
    vt.includes("DAY") || 
    vt.includes("DAYCASE") || 
    vt.includes("طبيب") || 
    vt.includes("دكتور")
  ) {
    return true;
  }

  // 4. Financial / Payment status column (column3 / financialStatus)
  const col3 = String(p.column3 || "").toUpperCase().trim();
  const financial = String(p.financialStatus || "").toUpperCase().trim();
  if (
    col3 === "DC" || 
    /\bDC\b/.test(col3) || 
    col3.includes("DOCTOR") || 
    col3.includes("طبيب") || 
    col3.includes("دكتور") ||
    financial.includes("DOCTOR") ||
    financial.includes("طبيب") ||
    financial.includes("دكتور")
  ) {
    return true;
  }

  // 5. Accommodation class / flClassName indicating Day Case or Doctor Case
  const flClass = String(p.flClassName || "").toLowerCase().trim();
  if (flClass.includes("daycase") || flClass.includes("day case") || flClass.includes("يوم")) {
    return true;
  }

  // 6. Comments or notes containing doctor case keywords
  const comment = `${p.operativeComment || ""} ${p.postC || ""} ${p.column2 || ""}`.toLowerCase();
  const doctorCaseKeywords = [
    "doctor case", "doctor_case", "doctorcase", "doctor-case",
    "حالة طبيب", "حاله طبيب", "حالة دكتور", "حاله دكتور",
    "cash doctor", "كاش طبيب", "كاش دكتور",
    "doctor case surgery",
    "طرف دكتور", "طرف د.", "تبع دكتور", "تبع د.",
    "توصية دكتور", "توصيه دكتور", "خصم دكتور", "خصم طبيب"
  ];
  if (doctorCaseKeywords.some(kw => comment.includes(kw) || paidBy.includes(kw) || flClass.includes(kw))) {
    return true;
  }

  // 7. Check if VT has explicit HC
  if (vt.includes("HC") || vt.includes("HOSPITAL") || vt.includes("مستشفى") || vt.includes("INPATIENT")) {
    return false;
  }

  // 8. Check if column3 or contractor has corporate insurance
  if (col3.includes("HC") || col3.includes("HOSPITAL") || col3.includes("مستشفى")) {
    return false;
  }

  const contractor = String(p.contractorName || p.contractor || "").trim();
  if (contractor && !paidBy.includes("طبيب") && !paidBy.includes("دكتور")) {
    return false;
  }

  // Default for uncontracted cash surgical cases: DC
  return true;
}

export function isHospitalCase(p: any): boolean {
  return !isDoctorCase(p);
}

export function getORCaseType(p: any): 'DC' | 'HC' {
  return isDoctorCase(p) ? 'DC' : 'HC';
}

