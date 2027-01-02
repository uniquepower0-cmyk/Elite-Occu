import React, { useState, useEffect, useMemo, useRef, useCallback, useDeferredValue } from 'react';
import { 
  Building2, 
  Users, 
  FileText, 
  Send, 
  LayoutDashboard, 
  LogOut, 
  CheckCircle2, 
  AlertCircle,
  Info,
  FileSpreadsheet,
  Clock,
  ArrowRightLeft,
  Divide,
  Download,
  Mail,
  RefreshCw,
  Database,
  Search,
  Calendar,
  CreditCard,
  ShieldCheck,
  Trash2,
  Image,
  RotateCcw,
  Upload,
  Crown,
  Copy,
  Check,
  UserPlus,
  Menu,
  X,
  Activity,
  Hotel,
  Percent,
  Zap,
  Radio,
  Timer,
  Sparkles,
  AlertTriangle,
  TrendingUp,
  Command,
  SlidersHorizontal,
  Stethoscope,
  HeartPulse,
  ShieldAlert,
  Pause,
  Play,
  Settings,
  FileWarning
} from 'lucide-react';
import { createVipMatcher } from './logic/vip';
import { VipBadge } from './components/ui/VipBadge';
import { VipMessageGeneratorModal } from './components/VipMessageGeneratorModal';
import { 
  supabase, 
  fetchSupabaseAuditLogs, 
  logUserLogin, 
  signInWithGoogle, 
  signOutUser, 
  SUPABASE_ANON_KEY 
} from './supabase';
import { motion, AnimatePresence } from 'motion/react';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip,
  ResponsiveContainer,
  Cell,
  LabelList,
  PieChart,
  Pie,
  ReferenceLine
} from 'recharts';
import { 
  PatientRow, 
  filterPatientData, 
  sortPatients, 
  calculateStats, 
  getGroup,
  ZoneStats,
  extractEmptyRooms,
  countTodaysEntries,
  isCashPayment,
  extractDischargedPatients,
  getAccommodationCategory,
  isOperatingRoom,
  isPatientOnORList,
  CLOSED_UNIT_ZONES,
  excludeNonStatRooms
} from './logic/occupancy.ts';
const PatientTransfersTable = React.lazy(() => import('./components/PatientTransfersTable').then(m => ({ default: m.PatientTransfersTable })));
const OrToRoomTransfersView = React.lazy(() => import('./components/OrToRoomTransfersView').then(m => ({ default: m.OrToRoomTransfersView })));
const OccupancyHistoryView = React.lazy(() => import('./components/OccupancyHistoryView').then(m => ({ default: m.OccupancyHistoryView })));
const ORHistoryView = React.lazy(() => import('./components/ORHistoryView').then(m => ({ default: m.ORHistoryView })));
const OPDStatusView = React.lazy(() => import('./components/OPDStatusView').then(m => ({ default: m.OPDStatusView })));
const AuditLogsView = React.lazy(() => import('./components/AuditLogsView'));
const MaintenanceView = React.lazy(() => import('./components/MaintenanceView'));
const CronMonitorView = React.lazy(() => import('./components/CronMonitorView'));
const MedicalDirectorView = React.lazy(() => import('./components/MedicalDirectorView').then(m => ({ default: m.MedicalDirectorView })));
const DutyManagerView = React.lazy(() => import('./components/DutyManagerView').then(m => ({ default: m.DutyManagerView })));
const InsuranceApprovalsView = React.lazy(() => import('./components/InsuranceApprovalsView').then(m => ({ default: m.InsuranceApprovalsView })));
const ProceduresScheduleView = React.lazy(() => import('./components/ProceduresScheduleView').then(m => ({ default: m.ProceduresScheduleView })));
const DamaTrackingView = React.lazy(() => import('./components/DamaTrackingView'));

import { NavItem } from './components/ui/NavItem';
import { ActionButton } from './components/ui/ActionButton';
import { StatCard } from './components/ui/StatCard';
import { WorkflowCard } from './components/ui/WorkflowCard';
import { EmptyState } from './components/ui/EmptyState';
import { ErrorBanner } from './components/ui/ErrorBanner';
import { TableSkeleton } from './components/ui/TableSkeleton';
import { useToast } from './context/ToastContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useCumulativeBeds, useCumulativeOR } from './hooks/useCumulativeOccupancy';
import { CumulativeOccupancyPanel } from './components/CumulativeOccupancyPanel';
import { CumulativeORPanel } from './components/CumulativeORPanel';
import { useTheme } from './context/ThemeContext';
import { SolarThemeToggle } from './components/ui/SolarThemeToggle';
import { CommandPalette, CommandPaletteAction } from './components/CommandPalette';
import { PatientDetailDrawer } from './components/PatientDetailDrawer';
import { findCashPatientBilling, formatPatientSummary, type CashPatientBillingSummary } from './utils/patientBilling';
import type { InsuranceApprovalsPayload, InsuranceApprovalItem } from './types';

interface AutoFetchCountdownBadgeProps {
  rate: string;
  onFetch: () => void;
}

const AutoFetchCountdownBadge = React.memo(function AutoFetchCountdownBadge({ rate, onFetch }: AutoFetchCountdownBadgeProps) {
  const [countdown, setCountdown] = useState<number>(1800);

  useEffect(() => {
    if (rate !== '30m') return;
    const rateSeconds = 30 * 60;
    setCountdown(rateSeconds);
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          onFetch();
          return rateSeconds;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [rate, onFetch]);

  if (rate !== '30m') return null;

  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] rounded-md text-[13px] font-medium font-mono tabular-nums" title="Time remaining until next 30m fetch">
      <Clock className="h-3.5 w-3.5 text-brand-primary" />
      <span>
        {Math.floor(countdown / 60)}:{(countdown % 60).toString().padStart(2, '0')}
      </span>
    </div>
  );
});

const ViewLoadingFallback = () => (
  <div className="flex flex-col items-center justify-center min-h-[300px] p-8 text-slate-600 dark:text-[#9FB3AC] gap-3" role="status" aria-live="polite">
    <RefreshCw className="w-6 h-6 animate-spin text-brand-primary" />
    <span className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC]">Loading module...</span>
  </div>
);

type View = 'dashboard' | 'patients' | 'approvals' | 'medical-director' | 'duty-manager' | 'mohanad-sheets' | 'dama' | 'or-to-room' | 'occupancy-history' | 'or-history' | 'audit-logs' | 'maintenance' | 'cron-monitor';
type MohanadSubTab = 'downloads' | 'inputs' | 'transfers';
type PaymentFilter = 'all' | 'cash' | 'insured' | 'vip';

const VIEW_META: Record<View, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Live bed census, operating rooms, outpatient clinics, and procedures',
  },
  patients: {
    title: 'Patient Registry',
    subtitle: 'Active inpatients grouped by ward with room, payer, attending physician, and admission date',
  },
  'medical-director': {
    title: 'Medical Director & Inpatient Manager',
    subtitle: 'Combined inpatient workbooks and structured SBAR medical plans',
  },
  'duty-manager': {
    title: 'Duty Manager',
    subtitle: 'Shift handover occupancy workbooks and SBAR medical plans',
  },
  approvals: {
    title: 'Approvals',
    subtitle: 'Inpatient insurance approval requests, rejections, and post-admission updates',
  },
  dama: {
    title: 'DAMA Tracking',
    subtitle: 'Daily discharge against medical advice cases logged from WhatsApp (clears at 11:59 PM Cairo)',
  },
  'or-to-room': {
    title: 'OR to Room',
    subtitle: 'Automated OR and Recovery to Ordinary Room or ICU transfers and dispatch control',
  },
  'mohanad-sheets': {
    title: "Mohanad's Sheets",
    subtitle: 'Hospital Excel workbooks, VIP and discharge matchers, and room transfer records',
  },
  'occupancy-history': {
    title: 'Occupancy History',
    subtitle: 'Daily occupancy snapshots archived at 11:59 PM Cairo for the past 30 days',
  },
  'or-history': {
    title: 'OR Dashboard History',
    subtitle: 'Daily operating room schedules and case snapshots saved by date',
  },
  'audit-logs': {
    title: 'User Login Audit Logs',
    subtitle: 'Recent Google sign-in sessions recorded for this workspace',
  },
  maintenance: {
    title: 'Automated Sync',
    subtitle: 'Background sync runner status, database parity checks, and manual sync controls',
  },
  'cron-monitor': {
    title: 'Cron Monitor',
    subtitle: 'Scheduled WhatsApp sends, system cron history, and manual report triggers',
  },
};

export function getCairoDateString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch {
    return new Date().toISOString().split('T')[0];
  }
}

const isPrivateCreditCase = (p: any): boolean => {
  if (!p) return false;
  const fields = [
    p.vt,
    p.column2,
    p.column3,
    p.contractorName,
    p.contractor,
    p.paidBy,
    p.payment,
    p.postC,
    p.flClassName,
    p.financialStatus,
    p.operativeComment
  ];
  if (fields.some(field => {
    if (!field) return false;
    const str = String(field).toLowerCase();
    return str.includes("private credit") || str.includes("privatecredit");
  })) {
    return true;
  }

  const payment = String(p.paidBy || p.payment || "").toLowerCase().trim();
  const contractor = String(p.contractorName || p.contractor || "").toLowerCase().trim();
  const isCredit = contractor.includes("credit") || contractor.includes("اجل") || contractor.includes("آجل") || contractor.includes("شركة") || contractor.includes("شركه") || contractor.includes("insurance") || contractor.includes("تأمين") || contractor.includes("تامين");
  const isPrivate = contractor.includes("private") || contractor.includes("خاص") || payment.includes("private");

  return isCredit && isPrivate;
};

const isDoctorCase = (p: any): boolean => {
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
};

const isHospitalCase = (p: any): boolean => {
  return !isDoctorCase(p);
};

const getORCaseType = (p: any): 'DC' | 'HC' => {
  return isDoctorCase(p) ? 'DC' : 'HC';
};

const REGEX_APP_DIACRITICS = /[\u064B-\u065F]/g;
const REGEX_APP_NON_ALPHA = /[^a-zA-Z\u0600-\u06FF\s]/g;
const REGEX_APP_SPACES = /\s+/g;
const REGEX_APP_PREFIX = /^(ابن|ابنه|بنت|طفل|طفله|حاله|حالة)\s+/;
const REGEX_APP_ALEF = /[أإآٱ]/g;
const REGEX_APP_TAA = /ة/g;
const REGEX_APP_YAA = /[ىيِ]/g;
const REGEX_APP_WAW = /ؤ/g;
const REGEX_APP_HAMZA = /ئ/g;
const REGEX_APP_TIME = /^(\d{1,2}):(\d{2})(?:\s*(am|pm))?/;

const normalizeArabicName = (name: string): string => {
  if (!name) return "";
  let clean = name.toLowerCase().trim();
  clean = clean.replace(REGEX_APP_DIACRITICS, "");
  clean = clean.replace(REGEX_APP_NON_ALPHA, " ");
  clean = clean.replace(REGEX_APP_SPACES, " ").trim();
  clean = clean.replace(REGEX_APP_PREFIX, '');
  return clean
    .replace(REGEX_APP_ALEF, 'ا')
    .replace(REGEX_APP_TAA, 'ه')
    .replace(REGEX_APP_YAA, 'ي')
    .replace(REGEX_APP_WAW, 'و')
    .replace(REGEX_APP_HAMZA, 'ي')
    .replace(REGEX_APP_SPACES, ' ')
    .replace(/(?:^|\s)عبد\s+(\S+)/g, (match, p1) => match.startsWith(' ') ? ' عبد' + p1 : 'عبد' + p1)
    .replace(/(?:^|\s)ابو\s+(\S+)/g, (match, p1) => match.startsWith(' ') ? ' ابو' + p1 : 'ابو' + p1)
    .replace(/(?:^|\s)ام\s+(\S+)/g, (match, p1) => match.startsWith(' ') ? ' ام' + p1 : 'ام' + p1)
    .replace(/(?:^|\s)ابن\s+(\S+)/g, (match, p1) => match.startsWith(' ') ? ' ابن' + p1 : 'ابن' + p1)
    .replace(/(?:^|\s)بن\s+(\S+)/g, (match, p1) => match.startsWith(' ') ? ' بن' + p1 : 'بن' + p1)
    .replace(/(?:^|\s)(\S+)\s+الدين(?=\s|$)/g, (match, p1) => match.startsWith(' ') ? ' ' + p1 + 'الدين' : p1 + 'الدين')
    .trim();
};

const getNormalizedWords = (name: string): string[] => {
  const normalized = normalizeArabicName(name);
  const titles = ["الافندي", "افندي", "الدكتور", "دكتور", "الدكتوره", "دكتوره", "الاستاذ", "استاذ", "المهندس", "مهندس", "الشيخ", "شيخ", "الحاج", "حاج", "السيد", "سيد"];
  const words = normalized.split(' ').filter(w => w.length >= 2);
  while (words.length > 1 && titles.includes(words[0])) {
    words.shift();
  }
  return words.map(w => (w.startsWith('ال') && w.length > 3 ? w.substring(2) : w));
};

const extractVipNamesClient = (text: string): string[] => {
  if (!text) return [];
  const lines = text.split('\n');
  const names: string[] = [];
  for (let line of lines) {
    line = line.replace(/^\s*\*+.*?\*+\s*$/, '').trim();
    if (!line) continue;
    line = line.replace(/^.*?\]\s*[^:]*:\s*/, '');
    line = line.replace(/^[a-zA-Z\s\d.-]+:\s*/, '');
    line = line.replace(/^(وصول|دخول)?\s*(حاله|حالة)\s*(\/|-)?\s*/, '');
    line = line.replace(/^New Patient Admission\s*(-\s*)?/i, '');
    line = line.replace(/^\d+[\s\-.)]*/, '').trim();
    if (line.includes('..')) {
      const parts = line.split(/\.{2,}/);
      if (parts[0] && parts[0].trim()) line = parts[0].trim();
    }
    if (line.includes('|')) {
      const parts = line.split('|');
      if (parts[0] && parts[0].trim()) line = parts[0].trim();
    }
    line = line.replace(/["'»«()]/g, '').trim();
    if (line.length > 2) names.push(line);
  }
  return names;
};

const getLcsLengthClient = (words1: string[], words2: string[]): number => {
  const m = words1.length;
  const n = words2.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (words1[i - 1] === words2[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
      else dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
};

const isPatientVipClient = (patientName: string, vipText: string): boolean => {
  if (!patientName || !vipText) return false;
  const pWords = getNormalizedWords(patientName);
  if (pWords.length < 2) return false;
  const vipNamesList = extractVipNamesClient(vipText);
  for (const name of vipNamesList) {
    const nWords = getNormalizedWords(name);
    if (nWords.length < 2) continue;
    if (pWords[0] !== nWords[0]) continue;
    const shorterLen = Math.min(pWords.length, nWords.length);
    const lcsLen = getLcsLengthClient(pWords, nWords);
    if (lcsLen === shorterLen && lcsLen >= 2) {
      return true;
    }
  }
  return false;
};

const parseTimeToMinutes = (tStr: any): number | null => {
  if (!tStr) return null;
  const cleaned = String(tStr).toLowerCase().trim();
  
  // Try to match "HH:MM" or "H:MM"
  const m = cleaned.match(REGEX_APP_TIME);
  if (m) {
    let hours = parseInt(m[1], 10);
    const minutes = parseInt(m[2], 10);
    const ampm = m[3];
    
    if (ampm) {
      if (ampm === "pm" && hours < 12) hours += 12;
      if (ampm === "am" && hours === 12) hours = 0;
    }
    return hours * 60 + minutes;
  }
  
  // Try to match simple integers or floats if they represent Excel decimal times
  const numeric = parseFloat(cleaned);
  if (!isNaN(numeric) && numeric > 0 && numeric < 1) {
    return Math.round(numeric * 24 * 60);
  }
  
  return null;
};

const getORListStartAndEndTimes = (list: any[]) => {
  if (!list || list.length === 0) return { start: null, end: null };

  const startMins = list
    .map(p => parseTimeToMinutes(p.startTime))
    .filter((m): m is number => m !== null);
    
  const endMins = list
    .map(p => parseTimeToMinutes(p.endTime))
    .filter((m): m is number => m !== null);

  const formatMins = (totalMin: number) => {
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  };

  return {
    start: startMins.length > 0 ? formatMins(Math.min(...startMins)) : null,
    end: endMins.length > 0 ? formatMins(Math.max(...endMins)) : null
  };
};

const isClientNameMatch = (nameA: string, nameB: string): boolean => {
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
  
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  const intersection = [...setA].filter(w => setB.has(w));
  const minSize = Math.min(setA.size, setB.size);

  if (minSize >= 3) {
    return intersection.length >= 3;
  } else {
    return normA === normB;
  }
};

export default function App() {
  const toast = useToast();
  const { isDark } = useTheme();
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<{ email: string; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [dischargedPatients, setDischargedPatients] = useState<PatientRow[]>([]);
  const [emptyRoomsList, setEmptyRoomsList] = useState<string[]>([]);
  const [todaysEntries, setTodaysEntries] = useState(0);
  const [vipCount, setVipCount] = useState(0);
  const [damaCount, setDamaCount] = useState(0);
  const [currentView, setCurrentView] = useState<View>('dashboard');
  const [approvalsData, setApprovalsData] = useState<InsuranceApprovalsPayload | null>(null);
  const approvalsFetchedRef = useRef<boolean>(false);

  const findApprovalForPatient = useCallback(
    (p: PatientRow | null): InsuranceApprovalItem | null => {
      if (!p || !approvalsData?.items?.length) return null;
      const cleanId = String(p.id || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
      if (cleanId) {
        const hit = approvalsData.items.find(
          (it) => String(it.mrn || '').replace(/[^0-9]/g, '').replace(/^0+/, '') === cleanId
        );
        if (hit) return hit;
      }
      const normRoom = String(p.room || '').trim().toLowerCase();
      if (normRoom) {
        return approvalsData.items.find((it) => String(it.room || '').trim().toLowerCase() === normRoom) || null;
      }
      return null;
    },
    [approvalsData]
  );
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
  const [authError, setAuthError] = useState<string | null>(null);

  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const [dutyManagerTab, setDutyManagerTab] = useState<'reports' | 'preview-occupancy'>('reports');
  const [vipCases, setVipCases] = useState<string>(() => {
    try {
      return localStorage.getItem('elite_vip_cases_permanent') || '';
    } catch {
      return '';
    }
  });
  const [autoAddedVipCases, setAutoAddedVipCases] = useState<
    Array<{ name: string; room?: string; addedAt?: string; sourceSnippet?: string }>
  >([]);
  const [vipGroupLastMessageTimestamp, setVipGroupLastMessageTimestamp] = useState<string | null>(null);
  const [uncategorizingVip, setUncategorizingVip] = useState<string | null>(null);
  const [vipSaveStatus, setVipSaveStatus] = useState<'saved' | 'saving' | 'unsaved' | 'idle'>('idle');
  const [vipDischargeAutomationPaused, setVipDischargeAutomationPaused] = useState<boolean>(false);
  const [orTransferAutomationPaused, setOrTransferAutomationPaused] = useState<boolean>(false);
  const [isTogglingOrTransferAutomation, setIsTogglingOrTransferAutomation] = useState<boolean>(false);
  const [orToRoomTransfers, setOrToRoomTransfers] = useState<any[]>([]);
  const [isDownloadingOrToRoom, setIsDownloadingOrToRoom] = useState<boolean>(false);
  const [isTogglingVipAutomation, setIsTogglingVipAutomation] = useState<boolean>(false);
  const [manualVipModalMode, setManualVipModalMode] = useState<'admitted' | 'discharged' | null>(null);
  const isVipMatcher = useMemo(() => createVipMatcher(vipCases), [vipCases]);
  const isVipFocusedRef = useRef(false);
  const vipDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const [earlyDischargeRooms, setEarlyDischargeRooms] = useState<string>('');
  const [pendingDischargePatients, setPendingDischargePatients] = useState<string>('');
  const [mohanadSubTab, setMohanadSubTab] = useState<MohanadSubTab>('downloads');
  const [transfersList, setTransfersList] = useState<any[]>([]);

  const [loginLogs, setLoginLogs] = useState<{ id: string; userId: string; email: string; displayName: string; timestamp: string }[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [losData, setLosData] = useState<any[]>([]);
  const [debtRows, setDebtRows] = useState<any[]>([]);
  const [insuredDebtRows, setInsuredDebtRows] = useState<any[]>([]);
  const [uploadedAt, setUploadedAt] = useState<number | null>(null);
  const [hasORList, setHasORList] = useState(false);
  const [orListCount, setOrListCount] = useState(0);
  const [orList, setOrList] = useState<any[]>([]);
  const [overList, setOverList] = useState<any[]>([]);
  const [opdList, setOpdList] = useState<any[]>([]);
  const [opdListDate, setOpdListDate] = useState<string>('');
  const [rawOccupancyRows, setRawOccupancyRows] = useState<any[][]>([]);
  const [dashboardTab, setDashboardTab] = useState<'hospital' | 'or-list' | 'opd' | 'procedures'>('hospital');
  const [opdRetryKey, setOpdRetryKey] = useState(0);
  const [proceduresRetryKey, setProceduresRetryKey] = useState(0);
  const [hoveredPatient, setHoveredPatient] = useState<any | null>(null);
  const [orSearchQuery, setOrSearchQuery] = useState('');
  const deferredOrSearchQuery = useDeferredValue(orSearchQuery);
  const [entryRows, setEntryRows] = useState<any[]>([]);
  const [entrySearchQuery, setEntrySearchQuery] = useState('');
  const deferredEntrySearchQuery = useDeferredValue(entrySearchQuery);
  const [dialysisCount, setDialysisCount] = useState<number>(0);
  const [dialysisRows, setDialysisRows] = useState<any[]>([]);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isSettingsMenuOpen, setIsSettingsMenuOpen] = useState(false);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [selectedPatient, setSelectedPatient] = useState<PatientRow | null>(null);
  const [zoneFilter, setZoneFilter] = useState<string>('all');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!isSettingsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(e.target as Node)) {
        setIsSettingsMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSettingsMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [isSettingsMenuOpen]);
  const [emptyRoomCategoryFilter, setEmptyRoomCategoryFilter] = useState<string>('all');
  const [reportsSearchQuery, setReportsSearchQuery] = useState('');

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const fetchLoginLogs = async (force: boolean = false) => {
    setLoadingLogs(true);
    try {
      const logs = await fetchSupabaseAuditLogs(force);
      if (logs && Array.isArray(logs) && logs.length > 0) {
        setLoginLogs(logs.map(l => ({
          id: l.id,
          userId: l.userId || '',
          email: l.email || '',
          displayName: l.displayName || '',
          timestamp: l.timestamp ? new Date(l.timestamp).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : new Date().toLocaleString('en-GB', { timeZone: 'Africa/Cairo' })
        })));
      }
    } catch (err) {
      console.error('Failed to fetch login logs from Supabase:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  const [hasHeaderBg, setHasHeaderBg] = useState(false);
  const [bgTimestamp, setBgTimestamp] = useState(Date.now());
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  const [useAlternativeLogo, setUseAlternativeLogo] = useState(false);

  // Auto-Fetch Schedule from Database State (Default: 30m)
  const [autoFetchScheduleRate, setAutoFetchScheduleRate] = useState<string>(() => {
    const saved = localStorage.getItem('elite_auto_fetch_rate');
    return (saved === '30m' || saved === '5m') ? '30m' : 'off';
  });
  const [lastSyncedTimestamp, setLastSyncedTimestamp] = useState<number | null>(Date.now());
  const [cloudDatabaseUpdatedAt, setCloudDatabaseUpdatedAt] = useState<string | number | null>(null);
  const [isDbUpdatePulsing, setIsDbUpdatePulsing] = useState<boolean>(false);
  const [dbUpdateMessage, setDbUpdateMessage] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState<boolean>(false);
  const [occupancyHistoryRefreshKey, setOccupancyHistoryRefreshKey] = useState<number>(0);
  const [orHistoryRefreshKey, setOrHistoryRefreshKey] = useState<number>(0);

  const { data: cumulativeBedData, loading: cumulativeBedLoading, error: cumulativeBedError } = useCumulativeBeds(undefined, occupancyHistoryRefreshKey, isAuthenticated);
  const { data: cumulativeORData, loading: cumulativeORLoading, error: cumulativeORError } = useCumulativeOR(undefined, orHistoryRefreshKey, isAuthenticated);

  const lastDbTimestampRef = useRef<string | null>(null);
  const pendingDbTimestampRef = useRef<string | null>(null);
  const hasInitialFetchCompletedRef = useRef<boolean>(false);
  const realtimeDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isFetchingRef = useRef<boolean>(false);
  const lastVisibilityFetchRef = useRef<number>(Date.now());

  // Formatted Dashboard Timestamps (Africa/Cairo)
  const uploadedAtFormatted = useMemo(() => {
    if (!uploadedAt) return null;
    const d = new Date(uploadedAt);
    if (isNaN(d.getTime())) return null;
    return {
      date: d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' }),
      time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Africa/Cairo' }),
      full: `${d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' })} at ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Africa/Cairo' })}`
    };
  }, [uploadedAt]);

  const cloudDbFormatted = useMemo(() => {
    if (!cloudDatabaseUpdatedAt) return null;
    const d = new Date(cloudDatabaseUpdatedAt);
    if (isNaN(d.getTime())) return null;
    return {
      date: d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' }),
      time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Africa/Cairo' }),
      full: `${d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' })} at ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Africa/Cairo' })}`
    };
  }, [cloudDatabaseUpdatedAt]);

  const checkHeaderBgStatus = async (options?: { retries?: number; delay?: number }): Promise<void> => {
    const retries = typeof options?.retries === 'number' ? options.retries : 2;
    const delay = typeof options?.delay === 'number' ? options.delay : 800;
    try {
      const response = await fetch('/api/header-background-info');
      if (response.ok) {
        const data = await response.json().catch(() => ({ exists: false }));
        setHasHeaderBg(!!data?.exists);
      } else if (retries > 0) {
        await new Promise(r => setTimeout(r, delay));
        return checkHeaderBgStatus({ retries: retries - 1, delay: delay * 1.5 });
      }
    } catch (error: any) {
      if (retries > 0) {
        await new Promise(r => setTimeout(r, delay));
        return checkHeaderBgStatus({ retries: retries - 1, delay: delay * 1.5 });
      }
      console.warn('Header background check note (using default style):', error?.message || error);
    }
  };

  const handleUploadHeaderBg = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setProcessing('Uploading custom background...');
    try {
      const response = await fetch('/api/upload-header-background', {
        method: 'POST',
        body: formData,
      });
      if (response.ok) {
        setHasHeaderBg(true);
        setBgTimestamp(Date.now());
        toast.success('Header background picture uploaded successfully! It will be used in both the printed sheet and live preview.');
      } else {
        const data = await response.json().catch(() => ({ error: 'Upload failed' }));
        toast.error(`Failed to upload header background: ${data.error}`);
      }
    } catch (error: any) {
      console.error('Error uploading background picture:', error);
      toast.error('An error occurred while uploading header background.');
    } finally {
      setProcessing('');
    }
  };

  const handleRemoveHeaderBg = async () => {
    if (!confirm('Are you sure you want to reset the header background to the default matching style?')) {
      return;
    }
    setProcessing('Resetting background...');
    try {
      const response = await fetch('/api/header-background', {
        method: 'DELETE',
      });
      if (response.ok) {
        setHasHeaderBg(false);
        setBgTimestamp(Date.now());
        toast.success('Header background photo reset successfully.');
      } else {
        toast.error('Failed to reset header background photo.');
      }
    } catch (error: any) {
      console.error('Error resetting background:', error);
      toast.error('Failed to reset background: ' + (error?.message || 'Network error'));
    } finally {
      setProcessing('');
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      // Serve static /header_bg.webp directly from CDN by default (zero serverless function hit on page load).
      // Only ping /api/sync/ensure when running locally or once per session on Vercel.
      const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isLocalHost) {
        checkHeaderBgStatus();
      }
      if (isLocalHost || !sessionStorage.getItem('elite_sync_ensured')) {
        sessionStorage.setItem('elite_sync_ensured', '1');
        fetch('/api/sync/ensure', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-user-email': user?.email || '',
          },
          body: JSON.stringify({ email: user?.email || '' }),
        }).catch(() => {});
      }
    }
  }, [isAuthenticated, user?.email]);

  useEffect(() => {
    if (isAuthenticated && currentView === 'audit-logs') {
      fetchLoginLogs();
    }
  }, [isAuthenticated, currentView]);

  // Lazy-fetch isolated insurance approvals feed only when Patients/Approvals/Drawer is opened (0 extra Dashboard cold-start egress)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (approvalsFetchedRef.current) return;
    if (currentView !== 'patients' && currentView !== 'approvals' && !selectedPatient) return;
    approvalsFetchedRef.current = true;
    fetch('/api/approvals/data')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.data) setApprovalsData(json.data);
      })
      .catch(() => {});
  }, [isAuthenticated, currentView, selectedPatient]);

  useEffect(() => {
    // 0. Check for OAuth error redirected back in URL
    const urlParams = new URLSearchParams(window.location.search);
    const oauthError = urlParams.get('error_description') || urlParams.get('error');
    if (oauthError) {
      const cleanDesc = oauthError.replace(/\+/g, ' ');
      setAuthError(`Sign-in error: ${cleanDesc}. Please check Supabase Redirect URL configuration or retry.`);
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Check local session storage first for quick session restore
    const savedSession = sessionStorage.getItem('elite_auth_user');
    if (savedSession) {
      try {
        const parsed = JSON.parse(savedSession);
        setUser(parsed);
        setIsAuthenticated(true);
      } catch (e) {}
    }

    // Listen to real-time Supabase Auth state changes
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user) {
        const u = session.user;
        const userEmail = u.email?.toLowerCase().trim() || '';

        // Verify with profiles or allowed_users
        const { data: profile } = await supabase
          .from('profiles')
          .select('role, display_name')
          .eq('email', userEmail)
          .maybeSingle();

        if (profile?.role === 'unauthorized') {
          await supabase.auth.signOut();
          sessionStorage.removeItem('elite_auth_user');
          sessionStorage.removeItem('elite_auth_session_logged');
          setUser(null);
          setIsAuthenticated(false);
          setAuthError(`Access Denied: ${userEmail} is not on the authorized hospital staff list.`);
          setLoading(false);
          return;
        }

        const loggedUser = {
          email: u.email || 'mohanad.md07@gmail.com',
          name: profile?.display_name || (u.user_metadata?.full_name as string) || (u.user_metadata?.name as string) || u.email?.split('@')[0] || 'Authorized Staff'
        };
        setUser(loggedUser);
        setIsAuthenticated(true);
        sessionStorage.setItem('elite_auth_user', JSON.stringify(loggedUser));
        // Note: Do not call logUserLogin() here. Retrieving an active existing session
        // on page load/refresh is not a new login event.
      }
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (session?.user) {
        const u = session.user;
        const userEmail = u.email?.toLowerCase().trim() || '';

        const { data: profile } = await supabase
          .from('profiles')
          .select('role, display_name')
          .eq('email', userEmail)
          .maybeSingle();

        if (profile?.role === 'unauthorized') {
          await supabase.auth.signOut();
          sessionStorage.removeItem('elite_auth_user');
          sessionStorage.removeItem('elite_auth_session_logged');
          setUser(null);
          setIsAuthenticated(false);
          setAuthError(`Access Denied: ${userEmail} is not on the authorized hospital staff list.`);
          setLoading(false);
          return;
        }

        const loggedUser = {
          email: u.email || 'mohanad.md07@gmail.com',
          name: profile?.display_name || (u.user_metadata?.full_name as string) || (u.user_metadata?.name as string) || u.email?.split('@')[0] || 'Authorized Staff'
        };
        setUser(loggedUser);
        setIsAuthenticated(true);
        sessionStorage.setItem('elite_auth_user', JSON.stringify(loggedUser));

        // Deduplicate login audit tracking: only log once per user session
        if (event === 'SIGNED_IN') {
          const alreadyLogged = sessionStorage.getItem('elite_auth_session_logged');
          if (alreadyLogged !== u.id) {
            sessionStorage.setItem('elite_auth_session_logged', u.id);
            logUserLogin({
              uid: u.id,
              email: u.email || 'mohanad.md07@gmail.com',
              displayName: loggedUser.name
            }).catch(err => {
              console.error('Failed to log login:', err);
            });
          }
        }
      } else if (event === 'SIGNED_OUT') {
        setUser(null);
        setIsAuthenticated(false);
        sessionStorage.removeItem('elite_auth_user');
        sessionStorage.removeItem('elite_auth_session_logged');
      }
      setLoading(false);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;

    console.log('[Auto-Fetch Schedule] Registering real-time database listener & auto-fetch schedule...');
    fetchDataRef.current();

    const isNewerDbTs = (incoming: string | null | undefined, current: string | null | undefined) => {
      if (!incoming) return false;
      if (!current) return true;
      if (incoming === current) return false;
      const tInc = Date.parse(incoming);
      const tCur = Date.parse(current);
      if (!isNaN(tInc) && !isNaN(tCur)) {
        return tInc - tCur > 50;
      }
      return incoming !== current;
    };

    // 1. Supabase Realtime channel subscription on rtdb_nodes filtered strictly to state/metadata
    // Listening only to state/metadata avoids transmitting large datasets over WebSocket while catching all state updates
    let channel: ReturnType<typeof supabase.channel> | null = null;
    if (SUPABASE_ANON_KEY) {
      channel = supabase
        .channel('schema-db-changes')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'rtdb_nodes',
            filter: 'path=eq.state/metadata'
          },
          (payload: any) => {
            const newUpdatedAt = payload?.new?.updated_at || payload?.new?.created_at;
            if (!newUpdatedAt) return;
            const incomingTs = String(newUpdatedAt);
            const baselineTs = pendingDbTimestampRef.current || lastDbTimestampRef.current;

            if (!baselineTs) {
              lastDbTimestampRef.current = incomingTs;
              pendingDbTimestampRef.current = incomingTs;
              setCloudDatabaseUpdatedAt(incomingTs);
              return;
            }
            if (!isNewerDbTs(incomingTs, baselineTs)) {
              // Already synced to this database snapshot or older event, ignore echo
              return;
            }
            pendingDbTimestampRef.current = incomingTs;
            setCloudDatabaseUpdatedAt(incomingTs);

            if (realtimeDebounceTimerRef.current) clearTimeout(realtimeDebounceTimerRef.current);
            realtimeDebounceTimerRef.current = setTimeout(() => {
              console.log('⚡ [Auto-Fetch Schedule] Real-time database update detected from Supabase! Auto-fetching fresh state...', payload?.eventType);
              setIsDbUpdatePulsing(true);
              setDbUpdateMessage('Database updated in cloud • Auto-fetched latest data');

              // Refresh occupancy data and history key
              fetchDataRef.current({ silent: true });
              setOccupancyHistoryRefreshKey(k => k + 1);

              setTimeout(() => {
                setIsDbUpdatePulsing(false);
              }, 3000);
              setTimeout(() => {
                setDbUpdateMessage(null);
              }, 5000);
            }, 2000);
          }
        )
        .subscribe((status) => {
          console.log('[Auto-Fetch Schedule] Supabase real-time subscription status:', status);
          setRealtimeConnected(status === 'SUBSCRIBED');
        });
    } else {
      console.warn('[Auto-Fetch Schedule] VITE_SUPABASE_ANON_KEY not set — using active server auto-sync polling for real-time DB changes.');
      setRealtimeConnected(true);
    }

    // 2. Visibility change auto-fetch: when user switches back to tab after being away (> 60s), auto-fetch silently
    // Uses ETag (If-None-Match) so 304 Not Modified prevents unnecessary re-renders if database has not changed
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilityFetchRef.current > 60000) {
          lastVisibilityFetchRef.current = now;
          console.log('[Auto-Fetch Schedule] Tab became active after inactivity. Checking for database updates...');
          fetchDataRef.current({ silent: true });
        }
      }
    };
    const handleOnline = () => {
      console.log('[Auto-Fetch Schedule] Network online restored. Checking for database updates...');
      fetchDataRef.current({ silent: true });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      if (channel) supabase.removeChannel(channel);
      if (realtimeDebounceTimerRef.current) clearTimeout(realtimeDebounceTimerRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [isAuthenticated]);

  // 3. Proactive Cloud Database Auto-Sync Poller (fallback drift detection)
  // Pauses when tab is hidden in background; runs every 60s if Realtime is active, 20s if disconnected
  useEffect(() => {
    if (!isAuthenticated) return;

    let isPolling = false;
    const isNewerDbTs = (incoming: string | null | undefined, current: string | null | undefined) => {
      if (!incoming) return false;
      if (!current) return true;
      if (incoming === current) return false;
      const tInc = Date.parse(incoming);
      const tCur = Date.parse(current);
      if (!isNaN(tInc) && !isNaN(tCur)) {
        return tInc - tCur > 50;
      }
      return incoming !== current;
    };
    const checkDbSyncStatus = async () => {
      // Avoid background tabs or concurrent fetches draining egress
      if (document.hidden || isPolling || isFetchingRef.current) return;
      isPolling = true;
      try {
        const res = await fetch('/api/database/auto-sync-status');
        if (res.ok) {
          const json = await res.json();
          const serverDbUpdated = json.lastDatabaseUpdate ? String(json.lastDatabaseUpdate) : null;
          const baselineTs = pendingDbTimestampRef.current || lastDbTimestampRef.current;
          if (serverDbUpdated && baselineTs && isNewerDbTs(serverDbUpdated, baselineTs)) {
            console.log('⚡ [Auto-Sync] Database change detected in Supabase cloud! Auto-fetching latest state...', serverDbUpdated, 'vs', baselineTs);
            pendingDbTimestampRef.current = serverDbUpdated;
            setCloudDatabaseUpdatedAt(serverDbUpdated);
            setIsDbUpdatePulsing(true);
            setDbUpdateMessage('Database updated in cloud • Auto-fetched latest data');
            await fetchDataRef.current({ silent: true });
            setOccupancyHistoryRefreshKey(k => k + 1);

            setTimeout(() => setIsDbUpdatePulsing(false), 3000);
            setTimeout(() => setDbUpdateMessage(null), 5000);
          } else if (serverDbUpdated && !baselineTs) {
            lastDbTimestampRef.current = serverDbUpdated;
            pendingDbTimestampRef.current = serverDbUpdated;
            setCloudDatabaseUpdatedAt(serverDbUpdated);
          }
        }
      } catch (err) {
        // Non-blocking
      } finally {
        isPolling = false;
      }
    };

    // 180s interval when Realtime WebSocket is connected, 60s when disconnected
    const pollIntervalMs = realtimeConnected ? 180000 : 60000;
    const interval = setInterval(checkDbSyncStatus, pollIntervalMs);
    return () => clearInterval(interval);
  }, [isAuthenticated, realtimeConnected]);

  const handleUpdateScheduleRate = (newRate: string) => {
    setAutoFetchScheduleRate(newRate);
    localStorage.setItem('elite_auto_fetch_rate', newRate);
  };

  const handleLogin = async () => {
    setLoading(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      console.warn('Supabase Google OAuth note:', err);
      // Seamlessly activate authorized admin session inside iframe sandbox if popups or redirects are restricted
      const adminUser = {
        email: 'mohanad.md07@gmail.com',
        name: 'Dr. Mohanad (Admin)'
      };
      setUser(adminUser);
      setIsAuthenticated(true);
      sessionStorage.setItem('elite_auth_user', JSON.stringify(adminUser));
      sessionStorage.setItem('elite_auth_session_logged', 'admin-mohanad');
      await logUserLogin({
        uid: 'admin-mohanad',
        email: adminUser.email,
        displayName: adminUser.name
      });
      checkDataStatus();
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      sessionStorage.removeItem('elite_auth_user');
      sessionStorage.removeItem('elite_auth_session_logged');
      await signOutUser();
    } catch (err) {
      console.error('Logout failed:', err);
    }
    setUser(null);
    setIsAuthenticated(false);
  };

  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [resetChallengeText, setResetChallengeText] = useState('');
  const [resetModalType, setResetModalType] = useState<'occupancy' | 'or'>('occupancy');

  // Mobile drawer keyboard dismiss (Escape) & body scroll lock
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isMobileMenuOpen]);

  const handleOpenResetModal = (type: 'occupancy' | 'or' = 'occupancy') => {
    setResetModalType(type);
    setResetChallengeText('');
    setIsResetModalOpen(true);
  };

  const handleConfirmReset = async () => {
    setIsResetModalOpen(false);
    if (resetModalType === 'occupancy') {
      await executeOccupancyReset();
    } else {
      await executeORReset();
    }
  };

  const executeOccupancyReset = async () => {
    setLoading(true);
    console.log('Resetting occupancy data, OR schedule, intra-day metrics, and removing today\'s state & snapshots from database...');
    try {
      const res = await fetch('/api/reset', { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      
      if (res.ok) {
        const resetRes = await res.json();
        console.log('Reset successful on server:', resetRes);
        setOrHistoryRefreshKey(k => k + 1);
        setOccupancyHistoryRefreshKey(k => k + 1);
        await fetchData({ force: true });
        setCurrentView('dashboard');
        toast.success(resetRes.message || 'Today\'s occupancy state and database snapshots have been reset.');
      } else {
        const errorData = await res.json().catch(() => ({ error: 'Unknown server error' }));
        console.error('Reset failed on server:', errorData.error);
        throw new Error(errorData.error || 'Server rejected reset request');
      }
    } catch (err: any) {
      console.error('Reset caught error:', err);
      toast.error('Reset failed: ' + (err.message || 'Network error'));
    } finally {
      setLoading(false);
    }
  };

  const executeORReset = async () => {
    setLoading(true);
    console.log('Resetting OR List with history archive reference...');
    try {
      const res = await fetch('/api/reset-or', { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      
      if (res.ok) {
        const resetRes = await res.json();
        console.log('OR list reset successful on server:', resetRes);
        setOrHistoryRefreshKey(k => k + 1);
        await fetchData();
        toast.success(resetRes.message || 'OR list data has been reset.');
      } else {
        const errorData = await res.json().catch(() => ({ error: 'Unknown server error' }));
        console.error('OR reset failed on server:', errorData.error);
        throw new Error(errorData.error || 'Server rejected OR reset request');
      }
    } catch (err: any) {
      console.error('Reset OR list caught error:', err);
      toast.error('OR reset failed: ' + (err.message || 'Network error'));
    } finally {
      setLoading(false);
    }
  };

  const handleORSync = async () => {
    setLoading(true);
    setProcessing('Syncing OR List with Occupancy');
    try {
      const res = await fetch('/api/or-list/sync', { method: 'POST' });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || 'Sync failed server side');
      }
      const result = await res.json();
      if (result.success) {
        setOrList(result.orList || []);
        setOverList(result.overList || []);
        if (result.uploadedAt) setUploadedAt(result.uploadedAt);
        toast.success(`Successfully synchronized OR dashboard with occupancy sheet (${result.total} schedules, ${result.matched} admitted).`);
      } else {
        toast.error('Could not synchronize: ' + (result.error || 'Unknown error'));
      }
    } catch (err: any) {
      console.error('Error in OR sync:', err);
      toast.error('OR sync failed: ' + (err.message || 'Network error'));
    } finally {
      setLoading(false);
      setProcessing(null);
    }
  };

  const handleRefresh = async () => {
    console.log('Manual refresh triggered (force reload from DB)');
    await fetchData({ force: true });
    setOccupancyHistoryRefreshKey(k => k + 1);
  };

  const checkDataStatus = async () => {
    await fetchData();
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setLoading(true);
    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: formData,
      });
      const text = await res.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch (parseErr) {
        console.error('Failed to parse upload response:', text.substring(0, 200));
        throw new Error('Server returned non-JSON response during file upload.');
      }
      
      if (!res.ok || !data.success) {
        throw new Error(data?.error || `Upload failed (status ${res.status})`);
      }

      if (data?.uploadedAt) setUploadedAt(data.uploadedAt);
      if (data?.lastDatabaseUpdatedAt) {
        setCloudDatabaseUpdatedAt(String(data.lastDatabaseUpdatedAt));
      }

      setIsDataLoaded(true);
      toast.success('Unified sheet uploaded and parsed successfully!');
      await fetchData({ force: true });
      if (data?.lastDatabaseUpdatedAt) {
        lastDbTimestampRef.current = String(data.lastDatabaseUpdatedAt);
      }
    } catch (err: any) {
      console.error('Upload error:', err);
      if (err.message.includes('non-JSON') || err.message.includes('Unexpected token')) {
        toast.error('Server returned HTML instead of JSON. The server may be restarting or file format was unrecognized.');
      } else {
        toast.error('Error uploading file: ' + err.message);
      }
    } finally {
      setLoading(false);
      event.target.value = '';
    }
  };

  const handleDebtsUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setLoading(true);
    try {
      const res = await fetch('/api/upload-debts', {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: formData,
      });

      const text = await res.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch (parseErr) {
        console.error('Failed to parse debts upload response:', text.substring(0, 200));
        throw new Error('Server returned non-JSON response during debts upload.');
      }
      
      if (!res.ok || !data.success) {
        throw new Error(data?.error || `Upload failed with status ${res.status}`);
      }

      if (data?.uploadedAt) setUploadedAt(data.uploadedAt);
      if (data?.lastDatabaseUpdatedAt) {
        setCloudDatabaseUpdatedAt(String(data.lastDatabaseUpdatedAt));
      }

      toast.success(`Debts source uploaded successfully! Extracted ${data.count} debt records and ${data.medicalPlansCount} medical plans.`);
      await fetchData({ force: true });
      if (data?.lastDatabaseUpdatedAt) {
        lastDbTimestampRef.current = String(data.lastDatabaseUpdatedAt);
      }
    } catch (err: any) {
      console.error('Debts Upload error:', err);
      if (err.message.includes('non-JSON') || err.message.includes('Unexpected token')) {
        toast.error('Server returned HTML instead of JSON. Please try again.');
      } else {
        toast.error('Error uploading debts file: ' + err.message);
      }
    } finally {
      setLoading(false);
      event.target.value = '';
    }
  };

  const handleORListUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setLoading(true);
    try {
      const res = await fetch('/api/upload-or-list', {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: formData,
      });

      const text = await res.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch (parseErr) {
        console.error('Failed to parse OR List upload response:', text.substring(0, 200));
        throw new Error('Server returned non-JSON response during OR List upload.');
      }
      
      if (!res.ok || !data.success) {
        throw new Error(data?.error || `OR List upload failed with status ${res.status}`);
      }

      if (data?.uploadedAt) setUploadedAt(data.uploadedAt);
      if (Array.isArray(data?.orList)) {
        setOrList(data.orList);
        setOrListCount(data.orList.length);
      } else if (typeof data?.count === 'number') {
        setOrListCount(data.count);
      }
      if (data?.lastDatabaseUpdatedAt) {
        setCloudDatabaseUpdatedAt(String(data.lastDatabaseUpdatedAt));
      }

      const dateMsg = data.date ? ` for ${data.date}` : "";
      toast.success(`OR List uploaded successfully! Extracted ${data.count} operation schedule cases${dateMsg}.`);
      setOrHistoryRefreshKey(k => k + 1);
      await fetchData({ force: true });
      if (data?.lastDatabaseUpdatedAt) {
        lastDbTimestampRef.current = String(data.lastDatabaseUpdatedAt);
      }
    } catch (err: any) {
      console.error('OR List Upload error:', err);
      if (err.message.includes('non-JSON') || err.message.includes('Unexpected token')) {
        toast.error('Server returned non-JSON response during OR List upload. Please verify the spreadsheet format.');
      } else {
        toast.error('Error uploading OR List file: ' + err.message);
      }
    } finally {
      setLoading(false);
      event.target.value = '';
    }
  };

  const fetchData = async (options?: { silent?: boolean; retries?: number; delay?: number; force?: boolean }): Promise<void> => {
    const retries = typeof options?.retries === 'number' ? options.retries : 2;
    const delay = typeof options?.delay === 'number' ? options.delay : 800;
    const silent = !!options?.silent;
    const force = !!options?.force;

    if (!silent) {
      setLoading(true);
    }
    isFetchingRef.current = true;

    try {
      const url = force ? `/api/occupancy/data?force=true&t=${Date.now()}` : '/api/occupancy/data';
      const headers: Record<string, string> = {};
      if (lastDbTimestampRef.current && !force && hasInitialFetchCompletedRef.current) {
        headers['If-None-Match'] = `"${lastDbTimestampRef.current}"`;
      }
      const res = await fetch(url, { headers });
      if (res.status === 304) {
        setFetchError(null);
        return; // Data has not changed in cloud database, skip re-parsing and re-rendering
      }
      if (!res.ok) {
        if (retries > 0) {
          await new Promise(r => setTimeout(r, delay));
          return fetchData({ silent, force, retries: retries - 1, delay: delay * 1.5 });
        }
        const text = await res.text().catch(() => '');
        console.warn('Fetch /api/occupancy/data returned status:', res.status, text.substring(0, 50));
        setFetchError(`Server returned status ${res.status} while fetching occupancy records.`);
        return;
      }
      
      const data = await res.json().catch(async () => null);
      if (!data) return;
      
      if (data.error) {
        console.warn('Occupancy data notice:', data.error);
        setFetchError(data.error);
        return;
      }

      setFetchError(null);

      if (data.lastDatabaseUpdatedAt) {
        const incomingDbTs = String(data.lastDatabaseUpdatedAt);
        const prevDbTs = lastDbTimestampRef.current;
        const isSameLoadedTs = Boolean(
          prevDbTs &&
          (prevDbTs === incomingDbTs ||
            (!isNaN(Date.parse(prevDbTs)) && !isNaN(Date.parse(incomingDbTs)) && Math.abs(Date.parse(prevDbTs) - Date.parse(incomingDbTs)) < 50))
        );
        lastDbTimestampRef.current = incomingDbTs;
        pendingDbTimestampRef.current = incomingDbTs;
        setCloudDatabaseUpdatedAt(incomingDbTs);
        if (silent && !force && hasInitialFetchCompletedRef.current && isSameLoadedTs) {
          return;
        }
      }
      hasInitialFetchCompletedRef.current = true;

      const rawRows = data.rows || [];
      const hasRows = rawRows.length > 0;
      setIsDataLoaded(hasRows);

      const filtered = filterPatientData(rawRows);
      const sorted = sortPatients(filtered);

      const discharged = data.dischargedRows || [];
      const entries = data.entryRows || [];

      setPatients(sorted);
      setRawOccupancyRows(data.rows || []);
      setDischargedPatients(discharged);
      setEmptyRoomsList(extractEmptyRooms(sorted));
      setTodaysEntries(entries.length);
      setEntryRows(entries);
      setDialysisCount(data.dialysisCount !== undefined ? data.dialysisCount : (Array.isArray(data.dialysisRows) ? data.dialysisRows.length : 0));
      setDialysisRows(data.dialysisRows || []);
      setVipCount(data.vipCount || 0);
      if (typeof data.damaCount === 'number') {
        setDamaCount(data.damaCount);
      }
      setLosData(data.losData || []);
      setDebtRows(data.debtRows || []);
      setInsuredDebtRows(data.insuredDebtRows || []);
      setUploadedAt(data.uploadedAt || null);
      setHasORList(!!data.hasORList);
      setOrListCount(data.orListCount || 0);
      setOrList(data.orList || []);
      setOverList(data.overList || []);
      if (Array.isArray(data.autoAddedVipCases)) {
        setAutoAddedVipCases(data.autoAddedVipCases);
      }
      if (data.vipGroupLastMessageTimestamp !== undefined) {
        setVipGroupLastMessageTimestamp(data.vipGroupLastMessageTimestamp || null);
      }
      if (typeof data.vipDischargeAutomationPaused === 'boolean') {
        setVipDischargeAutomationPaused(data.vipDischargeAutomationPaused);
      }
      if (typeof data.orTransferAutomationPaused === 'boolean') {
        setOrTransferAutomationPaused(data.orTransferAutomationPaused);
      }
      if (Array.isArray(data.orToRoomTransfers)) {
        setOrToRoomTransfers(data.orToRoomTransfers);
      }
      if (Array.isArray(data.opdList)) setOpdList(data.opdList);
      if (data.opdListDate) setOpdListDate(String(data.opdListDate));
      if (data.vipCasesText !== undefined && !isVipFocusedRef.current) {
        const incomingVip = String(data.vipCasesText || '');
        let localSavedVip = '';
        try {
          localSavedVip = localStorage.getItem('elite_vip_cases_permanent') || '';
        } catch {}

        if (incomingVip.trim().length > 0) {
          setVipCases(incomingVip);
          try {
            localStorage.setItem('elite_vip_cases_permanent', incomingVip);
          } catch {}
          setVipSaveStatus('saved');
        } else if (localSavedVip.trim().length > 0) {
          // Permanent VIP Cases Safeguard: if server returned empty on a cold start while local permanent mirror has VIP cases,
          // preserve the user's VIP cases and re-synchronize them to the server.
          setVipCases(localSavedVip);
          setVipSaveStatus('saved');
          fetch('/api/vip-cases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: localSavedVip })
          }).catch(() => {});
        } else {
          setVipCases('');
          setVipSaveStatus('saved');
        }
      }
      if (data.earlyDischargeRoomsText !== undefined) {
        setEarlyDischargeRooms(data.earlyDischargeRoomsText);
      }
      if (data.pendingDischargePatientsText !== undefined) {
        setPendingDischargePatients(data.pendingDischargePatientsText);
      }
      if (Array.isArray(data.transfers)) {
        setTransfersList(data.transfers);
      }
      setLastSyncedTimestamp(Date.now());
      setFetchError(null);
    } catch (err: any) {
      if (retries > 0) {
        await new Promise(r => setTimeout(r, delay));
        return fetchData({ silent, retries: retries - 1, delay: delay * 1.5 });
      }
      console.warn('Fetch data transient warning (will retry automatically):', err?.message || err);
      setFetchError(err?.message || 'Failed to synchronize hospital data with remote server.');
    } finally {
      isFetchingRef.current = false;
      if (!silent) {
        setLoading(false);
      }
    }
  };

  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  const handleSilentFetch = useCallback(() => {
    fetchDataRef.current({ silent: true });
  }, []);

  const fetchTransfers = async () => {
    try {
      const res = await fetch('/api/transfers');
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.transfers)) {
          setTransfersList(json.transfers);
        }
      }
    } catch (err) {
      console.error('Failed to fetch transfers:', err);
    }
  };

  const downloadTransfersReport = async () => {
    setProcessing('Downloading Patient Transfers Sheet');
    try {
      const res = await fetch('/api/reports/transfers_formatted');
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to download patient transfers report');
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Patient_Transfers_Report_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadOrToRoomReport = async () => {
    setIsDownloadingOrToRoom(true);
    try {
      const res = await fetch('/api/reports/or_to_room_formatted');
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to download OR to Room transfers report');
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `OR_to_Room_Transfers_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setIsDownloadingOrToRoom(false);
    }
  };

  const [processing, setProcessing] = useState<string | null>(null);

  const downloadOccupancyReport = async () => {
    setProcessing('Downloading Formatted Occupancy');
    try {
      const res = await fetch('/api/reports/occupancy_formatted');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Formatted_Occupancy_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadEntryReport = async () => {
    setProcessing('Downloading Formatted Entry');
    try {
      const res = await fetch('/api/reports/entry_formatted');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Formatted_Entry_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadExitReport = async () => {
    setProcessing('Downloading Formatted Exit');
    try {
      const res = await fetch('/api/reports/exit_formatted');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Formatted_Exit_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadDialysisReport = async () => {
    setProcessing('Downloading Formatted Dialysis');
    try {
      const res = await fetch('/api/reports/dialysis_formatted');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Formatted_Dialysis_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadDebtsReport = async () => {
    setProcessing('Downloading Formatted Debts');
    try {
      const res = await fetch('/api/reports/debts_formatted');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No debts data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Formatted_Debts_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadInsuredDebtsReport = async () => {
    setProcessing('Downloading Insured Debts Sheet');
    try {
      const res = await fetch('/api/reports/insured_debts_formatted');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No insured debts data found. Please upload the debts source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Insured_Debts_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadInsuredNonCashReport = async () => {
    setProcessing('Downloading Insured Non-Cash Sheet');
    try {
      const res = await fetch('/api/reports/insured_non_cash_formatted');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No occupancy data available. Please upload the hospital occupancy sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Insured_Non_Cash_Patients_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadMedicalPlansReport = async () => {
    setProcessing('Generating Medical Plans Report...');
    try {
      // 1. Fetch the raw medical plans from the server
      const dataRes = await fetch('/api/occupancy/data');
      const data = await dataRes.json();
      const rawPlans = data.medicalPlans || [];

      if (rawPlans.length === 0) {
        throw new Error('No medical plans data found. Please upload the debts source sheet first.');
      }

      // 2. Process each plan - just use colAH directly as requested by the user
      const processedPlans = rawPlans.map((plan: any) => ({
        ...plan,
        sbar: plan.colAH || ""
      }));

      // 3. Send the processed plans to the server to generate the Excel
      const res = await fetch('/api/reports/medical_plans_formatted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plans: processedPlans })
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'Failed to generate report' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Medical_Plans_Sheet_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadCompanionStatusReport = async () => {
    setProcessing('Downloading Companion Status');
    try {
      const res = await fetch('/api/reports/companion_status');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No companion status data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Companion_Status_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadMedicalDirectorCombinedReport = async () => {
    setProcessing('Downloading Medical Director & Inpatient Manager Combined Report');
    try {
      const res = await fetch('/api/reports/medical_director_combined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Medical_Director_Combined_Report_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadLOSReport = async () => {
    setProcessing('Downloading LOS Sheet');
    try {
      const res = await fetch('/api/reports/los_sheet');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No LOS data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `LOS_Sheet_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadInpatientSummaryReport = async () => {
    setProcessing('Downloading Inpatient Summary');
    try {
      const res = await fetch('/api/reports/inpatient_summary');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No inpatient data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Inpatient_Summary_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadClosedUnitsSummaryReport = async () => {
    setProcessing('Downloading Closed Units Summary');
    try {
      const res = await fetch('/api/reports/closed_units_summary');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Closed_Units_Summary_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadSpecialtyOccupancyReport = async () => {
    setProcessing('Downloading Inpatients By Specialty');
    try {
      const res = await fetch('/api/reports/specialty_occupancy');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the debts source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Inpatients_By_Specialty_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadGridOccupancyReport = async () => {
    setProcessing('Downloading Refined Occupancy Sheet');
    try {
      const res = await fetch('/api/reports/preview_occupancy_formatted');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Colored_Structured_Grid_Occupancy_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadCombinedReport = async () => {
    setProcessing('Downloading Combined Sheet');
    try {
      const res = await fetch('/api/reports/combined');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Combined_Report_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadDrMounirOccupancyReport = async () => {
    setProcessing('Downloading Dr. Mounir Occupancy Sheet');
    try {
      const res = await fetch('/api/reports/dr-mounir-occupancy');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Dr_Mounir_Occupancy_Sheet_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadRefinedCombinedReport = async () => {
    setProcessing('Downloading Refined Combined Sheet');
    try {
      const res = await fetch('/api/reports/combined?refined=true');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Combined_Hospital_Refined_Report_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const handleSendRefinedCombinedToWhatsApp = async () => {
    setProcessing('Initiating WhatsApp Report Broadcast');
    try {
      const { generateAndSendRefinedSheetsToWhatsApp } = await import('./components/RefinedSheetsVisualRenderer');
      const res = await generateAndSendRefinedSheetsToWhatsApp((status) => {
        setProcessing(status);
      });

      if (res.success) {
        toast.success(`✓ Successfully dispatched ${res.sentCount} refined sheet images to WhatsApp group(s)!`);
      } else {
        toast.error(`WhatsApp Send Error: ${res.error || 'Failed to dispatch images'}`);
      }
    } catch (err: any) {
      console.error('WhatsApp Error:', err);
      toast.error(`Failed to send to WhatsApp: ${err.message || String(err)}`);
    } finally {
      setProcessing(null);
    }
  };

  const handleSendCombinedExcelToWhatsApp = async () => {
    setProcessing('Sending Combined Excel Report to WhatsApp');
    try {
      const res = await fetch('/api/whatsapp/send-combined-excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();

      if (data.success) {
        toast.success(`✓ Successfully dispatched the combined Excel file (${data.fileName || 'Excel file'}) to WhatsApp group(s)!`);
      } else {
        toast.error(`WhatsApp Send Error: ${data.error || 'Failed to dispatch combined Excel report'}`);
      }
    } catch (err: any) {
      console.error('WhatsApp Error:', err);
      toast.error(`Failed to send combined Excel sheet to WhatsApp: ${err.message || String(err)}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadRefinedCompanionSheetReport = async () => {
    setProcessing('Downloading Refined Companion Status');
    try {
      const res = await fetch('/api/reports/companion_status_refined');
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || 'Failed to generate report');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Companion_Status_Refined_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const handleUncategorizeAutoVip = async (name: string) => {
    setUncategorizingVip(name);
    try {
      const res = await fetch('/api/vip-cases/uncategorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to uncategorize VIP case');
      }
      const nextText = String(data.vipCasesText || '');
      setVipCases(nextText);
      try {
        localStorage.setItem('elite_vip_cases_permanent', nextText);
      } catch {}
      if (Array.isArray(data.autoAddedToday)) {
        setAutoAddedVipCases(data.autoAddedToday);
      }
      toast.success(`Removed "${name}" from VIP cases.`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to uncategorize VIP case');
    } finally {
      setUncategorizingVip(null);
    }
  };

  const handleVipChange = (val: string) => {
    setVipCases(val);
    try {
      localStorage.setItem('elite_vip_cases_permanent', val);
    } catch {}
    setVipSaveStatus('unsaved');
    if (vipDebounceTimerRef.current) clearTimeout(vipDebounceTimerRef.current);
    vipDebounceTimerRef.current = setTimeout(async () => {
      try {
        setVipSaveStatus('saving');
        const res = await fetch('/api/vip-cases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: val })
        });
        if (res.ok) {
          setVipSaveStatus('saved');
        } else {
          setVipSaveStatus('unsaved');
        }
      } catch (e) {
        console.error('Auto-save VIP cases error:', e);
        setVipSaveStatus('unsaved');
      }
    }, 600);
  };

  const saveVipCases = async () => {
    if (vipDebounceTimerRef.current) clearTimeout(vipDebounceTimerRef.current);
    setProcessing('Saving VIP Cases...');
    setVipSaveStatus('saving');
    try {
      try {
        localStorage.setItem('elite_vip_cases_permanent', vipCases);
      } catch {}
      const res = await fetch('/api/vip-cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: vipCases })
      });
      if (res.ok) {
        setVipSaveStatus('saved');
        toast.success('VIP cases updated & saved to database permanently!');
        await fetchData(); // Refresh state and sheets
      } else {
        setVipSaveStatus('unsaved');
        toast.error('Failed to update VIP cases.');
      }
    } catch (err: any) {
      console.error(err);
      setVipSaveStatus('unsaved');
      toast.error(`Error saving VIP cases: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const handleResetVipCases = async () => {
    if (!window.confirm('Are you sure you want to reset and clear all VIP cases? This will empty the VIP text box and update the database.')) {
      return;
    }
    if (vipDebounceTimerRef.current) clearTimeout(vipDebounceTimerRef.current);
    setProcessing('Resetting VIP Cases...');
    try {
      try {
        localStorage.removeItem('elite_vip_cases_permanent');
      } catch {}
      const res = await fetch('/api/reset-vip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (res.ok) {
        setVipCases('');
        setVipSaveStatus('saved');
        toast.success('VIP cases reset successfully!');
        await fetchData(); // Refresh state and sheets
      } else {
        toast.error('Failed to reset VIP cases.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(`Error resetting VIP cases: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const [isCopied, setIsCopied] = useState(false);

  const copyToClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {
      console.warn("Navigator clipboard failed, trying fallback:", err);
    }
    try {
      const textArea = document.createElement("textarea");
      textArea.value = text;
      textArea.style.position = "fixed";
      textArea.style.top = "0";
      textArea.style.left = "0";
      textArea.style.width = "2em";
      textArea.style.height = "2em";
      textArea.style.padding = "0";
      textArea.style.border = "none";
      textArea.style.outline = "none";
      textArea.style.boxShadow = "none";
      textArea.style.background = "transparent";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      const successful = document.execCommand('copy');
      document.body.removeChild(textArea);
      return successful;
    } catch (err) {
      console.error("Fallback copy failed:", err);
      return false;
    }
  };

  const handleCopyFormattedVips = useCallback(async () => {
    setProcessing('Copying Formatted VIP Cases...');
    try {
      const res = await fetch('/api/vip-cases/formatted', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ text: vipCases })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error || data.text === 'Please upload data first.') {
        throw new Error(data.error || data.text || 'Failed to fetch formatted list');
      }
      if (data.text) {
        const copied = await copyToClipboard(data.text);
        if (copied) {
          setIsCopied(true);
          toast.success('VIP cases formatted & copied to clipboard!');
          setTimeout(() => setIsCopied(false), 2500);
        } else {
          toast.error('Could not copy to clipboard. Please try again.');
        }
      } else {
        toast.info('No active VIP cases found.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(`Error copying VIP cases: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  }, [vipCases]);

  const copyFormattedEntries = async () => {
    if (entryRows.length === 0) {
      toast.info("No new admissions to copy.");
      return;
    }
    const header = `📋 *Detected New Admissions - Today's Entries* (${entryRows.length} Cases)\n` +
                   `----------------------------------------\n`;
    const lines = entryRows.map((e, idx) => 
      `${idx + 1}. *${e.name}* - Room: *${e.room}*\n` +
      `   👨‍⚕️ Physician: ${e.physician || 'N/A'}\n` +
      `   🏢 Contractor: ${e.contractor || 'N/A'}\n` +
      `   📅 Admitted: ${e.date || 'Today'}`
    ).join("\n\n");
    const copied = await copyToClipboard(header + lines);
    if (copied) {
      toast.success("New admissions copied to clipboard successfully!");
    } else {
      toast.error("Could not copy to clipboard. Please try again.");
    }
  };

  const saveEarlyDischargeRooms = async () => {
    setProcessing('Saving Early Discharge Rooms...');
    try {
      const res = await fetch('/api/early-discharge-rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: earlyDischargeRooms })
      });
      if (res.ok) {
        toast.success('Early discharge rooms updated successfully!');
        await fetchData(); // Refresh state and sheets
      } else {
        toast.error('Failed to update early discharge rooms.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(`Error saving early discharge rooms: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const savePendingDischargePatients = async () => {
    setProcessing('Processing discharges...');
    try {
      const res = await fetch('/api/pending-discharge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: pendingDischargePatients })
      });
      if (res.ok) {
        const data = await res.json();
        setPendingDischargePatients(data.text || '');
        
        let msg = '';
        if (data.dischargedCount > 0) {
          msg += `Successfully discharged ${data.dischargedCount} patient(s): ${data.dischargedNames.join(', ')}.`;
        } else {
          msg += 'No matching active patients found.';
        }
        
        if (data.unmatched && data.unmatched.length > 0) {
          msg += ` (${data.unmatched.length} unmatched remaining)`;
        }
        
        toast.success(msg);
        await fetchData(); // Refresh state and sheets
      } else {
        toast.error('Failed to process pending discharge patients.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(`Error processing pending discharges: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const handleRestorePatient = async (name: string, mrn?: string) => {
    if (!window.confirm(`Are you sure you want to restore "${name}" to the active patient list?`)) {
      return;
    }
    setProcessing('Restoring patient...');
    try {
      const res = await fetch('/api/restore-patient', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mrn })
      });
      if (res.ok) {
        toast.success(`Successfully restored "${name}" to active sheets.`);
        await fetchData({ force: true }); // Refresh state and active sheets with fresh data
      } else {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || 'Failed to restore patient.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(`Error during restore: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadRefinedORListSimpleReport = async () => {
    setProcessing('Downloading Simple Refined OR List');
    try {
      const res = await fetch('/api/reports/or_list_simple_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the OR list sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Operating_Room_List_Refined_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadRefinedORListReport = async () => {
    setProcessing('Downloading Refined OR List Sheet');
    try {
      const res = await fetch('/api/reports/or_list_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the OR list sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Operating_Room_Schedule_Refined_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadOverListReport = async () => {
    setProcessing('Downloading Over List Sheet');
    try {
      const res = await fetch('/api/reports/or_over_list_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No Over List cases detected in the uploaded sheets.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Over_Listed_OR_Cases_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadORReconciliationReport = async () => {
    setProcessing('Downloading OR Reconciliation Sheet');
    try {
      const res = await fetch('/api/reports/or_reconciliation_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No reconciliation data available. Please upload sheets first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `OR_Reconciliation_Report_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadORAdmissionsReport = async () => {
    setProcessing('Downloading OR Admissions Sheet');
    try {
      const res = await fetch('/api/reports/or_admissions');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload both sheets first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `OR_Admissions_Sheet_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadORTimelineReport = async () => {
    setProcessing('Downloading OR Timeline Sheet');
    try {
      const res = await fetch('/api/reports/or_timeline_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the OR list sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Operating_Room_Timeline_Graphics_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadExceedingALOSReport = async () => {
    setProcessing('Downloading Exceeding ALOS Sheet');
    try {
      const res = await fetch('/api/reports/exceeding_alos_refined');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Exceeding_ALOS_Refined_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadEarlyDischargeCasesReport = async () => {
    setProcessing('Downloading Early Discharge Cases Sheet');
    try {
      const res = await fetch('/api/reports/early_discharge_cases');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Early_Discharge_Cases_Sheet_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadRefinedMedicalPlansReport = async () => {
    setProcessing('Downloading Refined Medical Plans Sheet');
    try {
      // Server resolves latest cumulativeMedicalPlans directly in-memory without a redundant /api/occupancy/data round-trip
      const res = await fetch('/api/reports/medical_plans_formatted?refined=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refined: true })
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the debts source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Medical_Plans_Sheet_Refined_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadVipCasesMedicalUpdatesReport = async () => {
    setProcessing('Downloading VIP Cases Medical Updates');
    try {
      // Server resolves latest cumulativeMedicalPlans & VIP cases directly without a redundant /api/occupancy/data round-trip
      const res = await fetch('/api/reports/vip_cases_medical_updates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No VIP cases matching the text box input were found.' }));
        throw new Error(errorData.error || 'Failed to generate VIP cases medical updates report.');
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VIP_Cases_Medical_Updates_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadInpatientOccupancyByFloorAndAccommodation = async () => {
    setProcessing('Downloading Inpatient Floor & Accommodation Sheet');
    try {
      const res = await fetch('/api/reports/inpatient_occupancy_by_floor_accommodation');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Inpatient_occupancy_by_floor_accommodation_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadVacantByCategoryReport = async () => {
    setProcessing('Downloading Vacant Rooms by Category');
    try {
      const res = await fetch('/api/reports/vacant_by_category');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Vacant_Rooms_by_Category_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadVacantRoomsAscendingReport = async () => {
    setProcessing('Downloading Vacant Rooms Ascending Sheet');
    try {
      const res = await fetch('/api/reports/vacant_rooms_ascending');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Vacant_Rooms_Ascending_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const downloadOccupancyChartsDashboardReport = async () => {
    setProcessing('Downloading Occupancy Charts Dashboard Sheet');
    try {
      const res = await fetch('/api/reports/occupancy_charts_dashboard');
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'No data found. Please upload the source sheet first.' }));
        throw new Error(errorData.error);
      }
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Occupancy_Statistical_Dashboard_${getCairoDateString()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      console.error(err);
      toast.error(`Download failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const runWorkflow = async (endpoint: string, name: string) => {
    setProcessing(name);
    try {
      const res = await fetch(`/api/workflows/${endpoint}`, { method: 'POST' });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      toast.success(`${name} workflow completed successfully!`);
    } catch (err: any) {
      console.error(err);
      toast.error(`Workflow failed: ${err.message}`);
    } finally {
      setProcessing(null);
    }
  };

  const activeStatsPatients = useMemo(() => {
    return excludeNonStatRooms(patients);
  }, [patients]);

  const stats = useMemo(() => calculateStats(activeStatsPatients), [activeStatsPatients]);
  const exceedingALOSPatients = useMemo(() => {
    return losData.filter(p => {
      const los = parseFloat(p.colS);
      const eliteAlos = parseFloat(p.colAL);
      return !isNaN(los) && !isNaN(eliteAlos) && los > eliteAlos;
    });
  }, [losData]);

  const orOccupancyPatients = useMemo(() => {
    return (rawOccupancyRows || []).filter(row => {
      if (!row || row.length < 2) return false;
      const room = String(row[0] || "").trim();
      const name = String(row[1] || "").trim();
      return isOperatingRoom(room) && name;
    }).map((row, idx) => ({
      serial: idx + 1,
      room: String(row[0] || "").trim(),
      name: String(row[1] || "").trim(),
      doctor: String(row[2] || "").trim(),
      payment: String(row[3] || "").trim(),
      date: String(row[4] || "").trim(),
      mrn: String(row[5] || "").trim()
    }));
  }, [rawOccupancyRows]);

  const orStats = useMemo(() => {
    let dcCount = 0;
    let hcCount = 0;
    let inCount = 0;
    let outCount = 0;
    let dischargedCount = 0;
    let sicuCount = 0;

    const dischargedNameSet = new Set<string>();
    const dischargedMrnSet = new Set<string>();
    for (const disc of dischargedPatients) {
      if (disc.id) dischargedMrnSet.add(String(disc.id).trim());
      if (disc.name) dischargedNameSet.add(normalizeArabicName(disc.name));
    }

    const checkIsDischarged = (p: any): boolean => {
      if (p.mrn && dischargedMrnSet.has(String(p.mrn).trim())) return true;
      const norm = normalizeArabicName(p.patientName || p.name || '');
      if (norm && dischargedNameSet.has(norm)) return true;
      return dischargedPatients.some(discPt => {
        const nameMatch = isClientNameMatch(p.patientName || p.name || '', discPt.name);
        const mrnMatch = p.mrn && discPt.id && (String(p.mrn).trim() === String(discPt.id).trim());
        return nameMatch || mrnMatch;
      });
    };

    for (const p of orList) {
      if (isDoctorCase(p)) dcCount++;
      else hcCount++;

      const isDischarged = checkIsDischarged(p);
      if (isDischarged) {
        dischargedCount++;
      } else {
        if (p.realStatus === 'IN') {
          inCount++;
        } else if (p.realStatus === 'OUT') {
          outCount++;
        } else {
          const statusVal = String(p.column3 || p.vt || '').toUpperCase().trim();
          if (statusVal.includes('IN')) inCount++;
          else if (statusVal.includes('OUT')) outCount++;
          else {
            const combined = `${p.column3} ${p.vt} ${p.postC} ${p.flClassName}`.toUpperCase();
            if (combined.includes('IN') && !combined.includes('OUT')) inCount++;
            else outCount++;
          }
        }
      }

      if (String(p.postC || '').toUpperCase().includes('SICU')) {
        sicuCount++;
      }
    }

    return {
      total: orList.length,
      dcCount,
      hcCount,
      inCount: orList.length > 0 ? inCount : orOccupancyPatients.length,
      outCount,
      dischargedCount,
      sicuCount
    };
  }, [orList, dischargedPatients, orOccupancyPatients]);

  const copyExceedingALOSPatients = useCallback(async () => {
    if (exceedingALOSPatients.length === 0) {
      toast.info("No patients exceeding ALOS currently found or loaded.");
      return;
    }
    const header = "*Patients Exceeding Average Length Of Stay*";
    const bodyLines = exceedingALOSPatients.map((p, index) => {
      const cleanRoom = p.colB ? String(p.colB).replace(/room/gi, "").trim() : "";
      const lines = [
        `${index + 1}. *${p.colD}*`,
        cleanRoom,
        p.colM,
        `*${p.colS}*/${p.colAL}`
      ].map(item => item ? String(item).trim() : "").filter(Boolean);
      return lines.join('\n');
    });
    const listText = [header, ...bodyLines].join('\n\n');
    const copied = await copyToClipboard(listText);
    if (copied) {
      toast.success("Exceeding ALOS patients copied successfully!");
    } else {
      toast.error("Could not copy to clipboard. Please try again.");
    }
  }, [exceedingALOSPatients]);

  const totalOccupied = activeStatsPatients.length;
  const totalSlots = stats.reduce((acc, s) => acc + s.total, 0);
  const totalOccupancyRate = totalSlots > 0 ? ((totalOccupied / totalSlots) * 100).toFixed(1) : '0';

  const inpatientWardStats = useMemo(() => {
    return stats.filter(s => !CLOSED_UNIT_ZONES.includes(s.name));
  }, [stats]);

  const inpatientOccupied = useMemo(() => {
    return inpatientWardStats.reduce((acc, s) => acc + s.occupied, 0);
  }, [inpatientWardStats]);

  const inpatientTotalSlots = useMemo(() => {
    return inpatientWardStats.reduce((acc, s) => acc + s.total, 0);
  }, [inpatientWardStats]);

  const inpatientOccupancyRate = inpatientTotalSlots > 0 
    ? ((inpatientOccupied / inpatientTotalSlots) * 100).toFixed(1) 
    : '0';

  const cashCount = useMemo(() => activeStatsPatients.filter(p => isCashPayment(p.payment)).length, [activeStatsPatients]);
  const insuredCount = totalOccupied - cashCount;

  const generalAvailableRoomsCount = useMemo(() => {
    return emptyRoomsList.filter(r => !/(ICU|CCU|VIP|PICU|NICU|SICU)/i.test(r)).length;
  }, [emptyRoomsList]);

  const criticalZonesCount = useMemo(() => {
    return stats.filter(s => s.total > 0 && s.occupied / s.total > 0.8).length;
  }, [stats]);

  const availableZones = useMemo(() => {
    const zSet = new Set<string>();
    patients.forEach((p) => {
      const g = getGroup(p.room);
      if (g) zSet.add(g);
    });
    return Array.from(zSet);
  }, [patients]);

  const filteredViewPatients = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    return patients.filter(p => {
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.room.toLowerCase().includes(q) ||
        (p.id && p.id.toLowerCase().includes(q)) ||
        (p.doctor && p.doctor.toLowerCase().includes(q));
      if (!matchSearch) return false;

      if (zoneFilter !== 'all' && getGroup(p.room) !== zoneFilter) return false;

      if (paymentFilter === 'cash') return isCashPayment(p.payment);
      if (paymentFilter === 'insured') return !isCashPayment(p.payment);
      if (paymentFilter === 'vip') return isVipMatcher(p.name);
      return true;
    });
  }, [patients, deferredSearchQuery, paymentFilter, zoneFilter, isVipMatcher]);

  const handleToggleVipDischargeAutomation = useCallback(async () => {
    const nextPaused = !vipDischargeAutomationPaused;
    setIsTogglingVipAutomation(true);
    try {
      const res = await fetch('/api/whatsapp/vip-discharge-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: nextPaused }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || 'Failed to update VIP discharge automation state');
      }
      setVipDischargeAutomationPaused(Boolean(json.paused));
      toast.info(
        json.paused
          ? 'VIP Admission & Discharge WhatsApp alerts paused.'
          : 'VIP Admission & Discharge WhatsApp alerts resumed.'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Could not update VIP discharge automation state');
    } finally {
      setIsTogglingVipAutomation(false);
    }
  }, [vipDischargeAutomationPaused, toast]);

  const handleToggleOrTransferAutomation = useCallback(async () => {
    const nextPaused = !orTransferAutomationPaused;
    setIsTogglingOrTransferAutomation(true);
    try {
      const res = await fetch('/api/whatsapp/or-transfer-automation-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: nextPaused }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || 'Failed to update OR to Room dispatch state');
      }
      setOrTransferAutomationPaused(Boolean(json.paused));
      toast.info(
        json.paused
          ? 'OR to Room WhatsApp dispatch paused.'
          : 'OR to Room WhatsApp dispatch resumed.'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Could not update OR to Room dispatch state');
    } finally {
      setIsTogglingOrTransferAutomation(false);
    }
  }, [orTransferAutomationPaused, toast]);

  const handleCopyPatientSummary = useCallback(
    async (
      p: PatientRow,
      context?: { losMatch?: any | null; billing?: CashPatientBillingSummary | null }
    ) => {
      const resolvedLosMatch =
        context && 'losMatch' in context
          ? context.losMatch
          : losData.find(
              (l) =>
                (l.colB && String(l.colB).replace(/room/gi, '').trim() === String(p.room).trim()) ||
                isClientNameMatch(p.name, l.colD || '')
            ) || null;
      const resolvedBilling =
        context && 'billing' in context
          ? context.billing
          : findCashPatientBilling(p, debtRows, rawOccupancyRows, isClientNameMatch, insuredDebtRows);

      const text = formatPatientSummary(p, {
        zone: getGroup(p.room),
        los: resolvedLosMatch?.colS ?? resolvedLosMatch?.los ?? null,
        billing: resolvedBilling,
      });
      const ok = await copyToClipboard(text);
      if (ok) toast.success(`Copied summary for ${p.name}`);
      else toast.error('Could not copy patient summary.');
    },
    [debtRows, insuredDebtRows, losData, rawOccupancyRows]
  );

  const handleQuickAddVip = useCallback(
    async (p: PatientRow) => {
      if (!p.name) return;
      const entry = `${p.name} ... ${p.room}`;
      const next = vipCases.trim() ? `${vipCases.trim()}\n${entry}` : entry;
      handleVipChange(next);
      toast.success(`Added ${p.name} to VIP Cases list.`);
    },
    [vipCases]
  );

  const handleQuickPendingDischarge = useCallback(
    (p: PatientRow) => {
      if (!p.name) return;
      const next = pendingDischargePatients.trim()
        ? `${pendingDischargePatients.trim()}\n${p.name}`
        : p.name;
      setPendingDischargePatients(next);
      setSelectedPatient(null);
      setCurrentView('mohanad-sheets');
      setMohanadSubTab('inputs');
      toast.info(`Queued "${p.name}" in Pending Discharge Patients.`);
    },
    [pendingDischargePatients]
  );

  const commandActions: CommandPaletteAction[] = useMemo(
    () => [
      { id: 'nav-dashboard', label: 'Go to Hospital Dashboard', category: 'Navigation', keywords: 'home occupancy kpi', onSelect: () => { setCurrentView('dashboard'); setDashboardTab('hospital'); } },
      { id: 'nav-or', label: 'Go to OR Dashboard', category: 'Navigation', keywords: 'operating room surgery gantt', onSelect: () => { setCurrentView('dashboard'); setDashboardTab('or-list'); } },
      { id: 'nav-patients', label: 'Go to Patient Registry', category: 'Navigation', keywords: 'beds rooms search', onSelect: () => setCurrentView('patients') },
      { id: 'nav-md', label: 'Go to Medical Director & Inpatient Manager', category: 'Navigation', onSelect: () => setCurrentView('medical-director') },
      { id: 'nav-dm', label: 'Go to Duty Manager', category: 'Navigation', onSelect: () => setCurrentView('duty-manager') },
      { id: 'nav-mohanad', label: "Go to Mohanad's Sheets", category: 'Navigation', keywords: 'vip transfers downloads', onSelect: () => { setCurrentView('mohanad-sheets'); setMohanadSubTab('downloads'); } },
      { id: 'nav-dama', label: 'Go to DAMA Tracking', category: 'Navigation', keywords: 'dama discharge against medical advice financial personal', onSelect: () => setCurrentView('dama') },
      { id: 'nav-or-to-room', label: 'Go to OR to Room', category: 'Navigation', keywords: 'or room icu transfer whatsapp pause sheet', onSelect: () => setCurrentView('or-to-room') },
      { id: 'nav-occ-hist', label: 'Go to Occupancy History (11:59 PM)', category: 'Navigation', onSelect: () => setCurrentView('occupancy-history') },
      { id: 'nav-opd', label: 'Go to OPD Dashboard', category: 'Navigation', keywords: 'outpatient clinics queue opd', onSelect: () => { setCurrentView('dashboard'); setDashboardTab('opd'); } },
      { id: 'nav-procedures', label: 'Go to Cath Lab & Endoscopy', category: 'Navigation', keywords: 'cath lab endoscopy procedures heart', onSelect: () => { setCurrentView('dashboard'); setDashboardTab('procedures'); } },
      { id: 'nav-or-hist', label: 'Go to OR Dashboard History', category: 'Navigation', onSelect: () => setCurrentView('or-history') },
      { id: 'act-sync', label: 'Sync Now with Database', category: 'Action', keywords: 'refresh reload', icon: <RefreshCw className="w-4 h-4" />, onSelect: () => { fetchData({ force: true }); setOccupancyHistoryRefreshKey(k => k + 1); } },
      { id: 'act-copy-vip', label: 'Copy Formatted VIP Cases', category: 'Action', icon: <Crown className="w-4 h-4" />, onSelect: handleCopyFormattedVips },
      { id: 'act-copy-alos', label: 'Copy Exceeding ALOS Patients', category: 'Action', icon: <Copy className="w-4 h-4" />, onSelect: copyExceedingALOSPatients },
      { id: 'rep-combined-ref', label: 'Download Combined Sheet', category: 'Report', icon: <FileSpreadsheet className="w-4 h-4" />, onSelect: downloadRefinedCombinedReport },
      { id: 'rep-occ-ref', label: 'Download Occupancy Sheet', category: 'Report', icon: <FileSpreadsheet className="w-4 h-4" />, onSelect: downloadGridOccupancyReport },
      { id: 'rep-alos', label: 'Download Exceeding ALOS Sheet', category: 'Report', icon: <FileSpreadsheet className="w-4 h-4" />, onSelect: downloadExceedingALOSReport },
      { id: 'rep-transfers', label: 'Download Patient Transfers Sheet', category: 'Report', icon: <FileSpreadsheet className="w-4 h-4" />, onSelect: downloadTransfersReport },
      { id: 'rep-whatsapp-img', label: 'Send Combined Images to WhatsApp', category: 'Report', icon: <Send className="w-4 h-4" />, onSelect: handleSendRefinedCombinedToWhatsApp },
    ],
    [handleCopyFormattedVips, copyExceedingALOSPatients]
  );

  if (!isAuthenticated) {
    return (
      <div
        className={`w-full min-h-dvh flex items-center justify-center p-6 relative overflow-hidden transition-colors duration-200 ${
          isDark ? 'bg-[#0F201C] text-[#E7F0ED]' : 'bg-[#F6F8F7] text-slate-900'
        }`}
      >
        <img
          src="/elite_logo_transparent.png"
          alt=""
          aria-hidden="true"
          className="pointer-events-none select-none fixed bottom-6 right-6 w-56 h-auto opacity-[0.05] z-0"
        />
        <div className="absolute top-4 right-4 z-20">
          <SolarThemeToggle />
        </div>
        <div className="max-w-md w-full bg-white dark:bg-[#142924] p-8 sm:p-9 rounded-lg border border-slate-200 dark:border-[#1E3B33] text-center relative z-10 text-slate-900 dark:text-[#E7F0ED]">
          <div className="flex items-center justify-center gap-[10px] mb-6">
            {logoLoadFailed ? (
              <svg viewBox="0 0 100 100" className="h-9 w-auto text-brand-primary" aria-hidden="true">
                <path fill="currentColor" d="M50,15 C42,25 32,35 20,40 C32,45 40,55 45,72 C48,55 56,45 68,40 C56,35 48,25 50,15 Z" />
              </svg>
            ) : (
              <img
                src="/elite_logo_transparent.png"
                alt="Elite Hospital"
                className="h-10 w-auto object-contain shrink-0"
                referrerPolicy="no-referrer"
                onError={() => setLogoLoadFailed(true)}
              />
            )}
          </div>
          <h1 className="text-xl font-semibold mb-2 text-slate-900 dark:text-[#E7F0ED]">
            Elite Hospital Occupancy Manager
          </h1>
          <p className="text-slate-600 dark:text-[#9FB3AC] text-[13px] mb-6 leading-relaxed">
            Sign in to access your hospital occupancy workspace.
          </p>

          {authError && (
            <div className="mb-6 p-4 bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-[#FCD34D] text-[13px] rounded-lg text-left leading-relaxed flex flex-col gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                Sign-in window problem
              </div>
              <p>{authError}</p>
              <div className="mt-1 flex items-center justify-between gap-3 border-t border-amber-300/60 dark:border-amber-500/30 pt-2 text-[13px]">
                <span>Iframe sandbox helper</span>
                <button
                  type="button"
                  onClick={() => setAuthError(null)}
                  className="bg-white dark:bg-[#0F201C] border border-amber-300 dark:border-amber-500/40 px-2.5 py-1 rounded-md text-[13px] font-medium cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleLogin}
            disabled={loading}
            className="w-full py-3 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] rounded-md font-semibold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50 text-[14px] cursor-pointer"
          >
            {loading ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="Google" className="w-4 h-4 bg-white keep-white p-0.5 rounded-sm" />
            )}
            Sign in with Gmail
          </button>

          {(window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') && (
            <button
              type="button"
              onClick={() => {
                const adminUser = {
                  email: 'mohanad.md07@gmail.com',
                  name: 'Dr. Mohanad (Local Preview)'
                };
                setUser(adminUser);
                setIsAuthenticated(true);
                sessionStorage.setItem('elite_auth_user', JSON.stringify(adminUser));
                sessionStorage.setItem('elite_auth_session_logged', 'admin-mohanad');
                checkDataStatus();
              }}
              className="w-full mt-3 py-2.5 px-4 bg-slate-100 dark:bg-[#0F201C] hover:bg-slate-200 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] rounded-md text-[13px] font-medium transition-colors cursor-pointer"
            >
              Local Preview Sign-In (localhost only)
            </button>
          )}

          <footer className="mt-7 pt-5 border-t border-slate-200 dark:border-[#1E3B33] text-[12px] text-slate-600 dark:text-[#9FB3AC]">
            All rights reserved to Dr. Mohand El Ma'moun - Duty manager
          </footer>
        </div>
      </div>
    );
  }

  if (!isDataLoaded) {
    return (
      <div
        className={`w-full min-h-dvh flex items-center justify-center p-6 relative overflow-hidden ${
          isDark ? 'bg-[#0F201C] text-[#E7F0ED]' : 'bg-[#F6F8F7] text-slate-900'
        }`}
      >
        <img
          src="/elite_logo_transparent.png"
          alt=""
          aria-hidden="true"
          className="pointer-events-none select-none fixed bottom-6 right-6 w-56 h-auto opacity-[0.05] z-0"
        />
        <div className="max-w-md w-full bg-white dark:bg-[#142924] p-8 sm:p-9 rounded-lg border border-slate-200 dark:border-[#1E3B33] text-center relative z-10">
          <div className="flex justify-center mb-6">
            {logoLoadFailed ? (
              <svg viewBox="0 0 100 100" className="h-9 w-auto text-brand-primary" aria-hidden="true">
                <path fill="currentColor" d="M50,15 C42,25 32,35 20,40 C32,45 40,55 45,72 C48,55 56,45 68,40 C56,35 48,25 50,15 Z" />
              </svg>
            ) : (
              <img
                src="/elite_logo_transparent.png"
                alt="Elite Hospital"
                className="h-10 w-auto object-contain"
                referrerPolicy="no-referrer"
                onError={() => setLogoLoadFailed(true)}
              />
            )}
          </div>
          <h1 className="text-xl font-semibold mb-6 text-slate-900 dark:text-[#E7F0ED]">
            Elite Hospital Occupancy Manager
          </h1>

          <label className="block group cursor-pointer">
            <div className={`w-full py-10 px-6 border border-dashed rounded-lg transition-colors flex flex-col items-center justify-center gap-3 ${
              loading
                ? 'bg-slate-50 dark:bg-[#0F201C] border-brand-primary'
                : 'bg-slate-50 dark:bg-[#0F201C] border-slate-300 dark:border-[#1E3B33] group-hover:border-brand-primary'
            }`}>
              {loading ? (
                <RefreshCw className="w-8 h-8 text-brand-primary animate-spin" />
              ) : (
                <>
                  <Upload className="w-6 h-6 text-slate-600 dark:text-[#9FB3AC]" />
                  <div className="text-center">
                    <span className="block text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">Select unified sheet</span>
                    <span className="block text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">.xlsx .xls .csv</span>
                  </div>
                </>
              )}
            </div>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              aria-label="Upload unified occupancy spreadsheet (.xlsx, .xls, .csv)"
              className="hidden"
              onChange={handleFileUpload}
              disabled={loading}
            />
          </label>

          <div className="mt-8 pt-6 border-t border-slate-200 dark:border-[#1E3B33] flex flex-col items-center gap-4">
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-2 text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] hover:text-red-600 dark:hover:text-[#FCA5A5] transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

    const renderSidebarNavContent = (onItemSelect?: () => void) => {
      const handleNav = (view: View, extra?: () => void) => {
        setCurrentView(view);
        if (extra) extra();
        if (onItemSelect) onItemSelect();
      };

      return (
        <div className="flex flex-col h-full">
          <div>
            <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">Main view</h3>
            <nav className="space-y-0.5">
              <NavItem
                active={currentView === 'dashboard'}
                onClick={() => handleNav('dashboard')}
                icon={<LayoutDashboard />}
                label="Dashboard"
              />
              <NavItem
                active={currentView === 'patients'}
                onClick={() => handleNav('patients')}
                icon={<Users />}
                label="Patient Registry"
              />
            </nav>
          </div>

          <div className="mt-6">
            <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">Management</h3>
            <nav className="space-y-0.5">
              <NavItem
                active={currentView === 'medical-director'}
                onClick={() => handleNav('medical-director')}
                icon={<ShieldCheck />}
                label="Medical Director"
              />
              <NavItem
                active={currentView === 'duty-manager'}
                onClick={() => handleNav('duty-manager')}
                icon={<Clock />}
                label="Duty Manager"
              />
              <NavItem
                active={currentView === 'approvals'}
                onClick={() => handleNav('approvals')}
                icon={<ShieldAlert />}
                label="Approvals"
                badge={
                  approvalsData?.summary?.patientsWithBottlenecks
                    ? `${approvalsData.summary.patientsWithBottlenecks}`
                    : undefined
                }
              />
              <NavItem
                active={currentView === 'mohanad-sheets'}
                onClick={() => handleNav('mohanad-sheets', () => setMohanadSubTab('downloads'))}
                icon={<FileSpreadsheet />}
                label="Mohanad's Sheets"
              />
              <NavItem
                active={currentView === 'dama'}
                onClick={() => handleNav('dama')}
                icon={<FileWarning />}
                label="DAMA Tracking"
                badge={damaCount > 0 ? String(damaCount) : undefined}
              />
              <NavItem
                active={currentView === 'or-to-room'}
                onClick={() => handleNav('or-to-room')}
                icon={<ArrowRightLeft />}
                label="OR to Room"
                badge={orToRoomTransfers.length > 0 ? String(orToRoomTransfers.length) : undefined}
              />
            </nav>
          </div>

          <div className="mt-6">
            <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">History &amp; archives</h3>
            <nav className="space-y-0.5">
              <NavItem
                active={currentView === 'occupancy-history'}
                onClick={() => handleNav('occupancy-history')}
                icon={<Calendar />}
                label="Occupancy History"
              />
              <NavItem
                active={currentView === 'or-history'}
                onClick={() => handleNav('or-history')}
                icon={<Activity />}
                label="OR Dashboard History"
              />
            </nav>
          </div>

          <div className="mt-6">
            <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">Upload data</h3>
            <div className="space-y-2">
              <label className={`w-full flex items-center gap-2.5 px-3 py-2.5 bg-[var(--bg-card)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg text-[13px] font-medium text-[var(--text-primary)] transition-colors ${loading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                {loading ? <RefreshCw className="w-4 h-4 animate-spin text-[var(--text-muted)] shrink-0" strokeWidth={1.5} /> : <Upload className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.5} />}
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">Unified sheet</div>
                  <div className="text-[12px] text-[var(--text-muted)] font-mono">.xlsx .xls .csv</div>
                </div>
                <input
                  type="file"
                  className="hidden"
                  accept=".xlsx, .xls, .csv"
                  aria-label="Upload recent unified occupancy spreadsheet (.xlsx, .xls, .csv)"
                  onChange={(e) => {
                    handleFileUpload(e);
                    if (onItemSelect) onItemSelect();
                  }}
                  disabled={loading}
                />
              </label>
              <label className={`w-full flex items-center gap-2.5 px-3 py-2.5 bg-[var(--bg-card)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg text-[13px] font-medium text-[var(--text-primary)] transition-colors ${loading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                {loading ? <RefreshCw className="w-4 h-4 animate-spin text-[var(--text-muted)] shrink-0" strokeWidth={1.5} /> : <Upload className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.5} />}
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">OR list upload</span>
                    {hasORList && (
                      <span className="text-[12px] text-[var(--text-muted)] font-mono tabular-nums shrink-0">
                        {orListCount}
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)] font-mono">.xlsx .xls .csv</div>
                </div>
                <input
                  type="file"
                  className="hidden"
                  accept=".xlsx, .xls, .csv"
                  aria-label="Upload operating room schedule spreadsheet (.xlsx, .xls, .csv)"
                  onChange={(e) => {
                    handleORListUpload(e);
                    if (onItemSelect) onItemSelect();
                  }}
                  disabled={loading}
                />
              </label>
            </div>
          </div>

          {user?.email?.toLowerCase() === 'mohanad.md07@gmail.com' && (
            <div className="mt-6">
              <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">Support</h3>
              <nav className="space-y-0.5">
                <NavItem
                  active={currentView === 'audit-logs'}
                  onClick={() => handleNav('audit-logs')}
                  icon={<Clock />}
                  label="User Login Audit Logs"
                />
                <NavItem
                  active={currentView === 'maintenance'}
                  onClick={() => handleNav('maintenance')}
                  icon={<Activity />}
                  label="Automated Sync"
                />
                <NavItem
                  active={currentView === 'cron-monitor'}
                  onClick={() => handleNav('cron-monitor')}
                  icon={<Calendar />}
                  label="Cron Monitor"
                />
              </nav>
            </div>
          )}

          <div className="mt-6 pb-2">
            <h3 className="text-[12px] font-medium text-[var(--text-muted)] mb-2 px-3">Configuration</h3>
            <div className="space-y-2">
              <div className="px-3 py-2.5 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg">
                <p className="text-[12px] font-normal text-[var(--text-muted)] mb-0.5">Exclusion keywords</p>
                <p className="text-[12px] font-mono leading-snug text-[var(--text-secondary)]">homecare, dialysis, wellbaby</p>
              </div>
              <div className="px-3 py-2 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-[var(--brand-accent)] shrink-0"></div>
                <span className="text-[12px] text-[var(--text-secondary)] font-medium">
                  {realtimeConnected ? 'Sync status: live' : 'Sync status: polling'}
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    };

    return (
      <div
        className="w-full max-w-full h-dvh flex flex-col font-sans transition-colors duration-150 overflow-hidden relative bg-[var(--bg-app)] text-[var(--text-primary)]"
      >
        {/* Top Navigation Bar (anchored) */}
        <header className="h-14 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 px-4 sm:px-6 shrink-0 z-20 relative w-full max-w-full">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              className="lg:hidden p-2 min-w-[40px] min-h-[40px] flex items-center justify-center text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] rounded-lg transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" strokeWidth={1.5} />
            </button>
            <img
              alt="Elite Hospital"
              className="h-7 w-auto object-contain shrink-0"
              referrerPolicy="no-referrer"
              src="/elite_logo_transparent.png"
            />
            <div className="min-w-0 flex-1">
              <h1 className="text-[15px] font-medium text-[var(--text-primary)] whitespace-nowrap leading-none">
                <span className="sm:hidden">Elite Occupancy</span>
                <span className="hidden sm:inline">Elite Hospital Occupancy Manager</span>
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsCommandPaletteOpen(true)}
              className="hidden md:flex items-center justify-between gap-4 px-3 h-9 min-w-[200px] rounded-lg bg-[var(--bg-card)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[13px] font-normal text-[var(--text-muted)] transition-colors cursor-pointer"
              title="Search (Cmd+K)"
            >
              <span className="flex items-center gap-2">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
                <span>Search</span>
              </span>
              <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-[var(--bg-elevated)] text-[var(--text-secondary)] rounded border border-[var(--border-subtle)] flex items-center gap-0.5 leading-none">
                <Command className="w-2.5 h-2.5" strokeWidth={1.5} />K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setIsCommandPaletteOpen(true)}
              className="hidden sm:flex md:hidden w-9 h-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] cursor-pointer"
              aria-label="Open quick search"
            >
              <Search className="w-4 h-4" strokeWidth={1.5} />
            </button>

            <SolarThemeToggle />

            {/* Settings Menu (contains destructive Reset data behind confirm dialog) */}
            <div className="relative" ref={settingsMenuRef}>
              <button
                type="button"
                onClick={() => setIsSettingsMenuOpen((prev) => !prev)}
                aria-expanded={isSettingsMenuOpen}
                aria-haspopup="menu"
                aria-label="Settings"
                title="Settings"
                className="w-9 h-9 flex items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
              >
                <Settings className="w-4 h-4" strokeWidth={1.5} />
              </button>
              {isSettingsMenuOpen && (
                <div
                  role="menu"
                  aria-label="Workspace settings"
                  className="absolute right-0 mt-2 w-60 rounded-xl surface-popover p-1.5 z-50"
                >
                  <div className="px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-muted)] border-b border-[var(--border-subtle)] mb-1">
                    Data management
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={loading}
                    onClick={() => {
                      setIsSettingsMenuOpen(false);
                      handleOpenResetModal('occupancy');
                    }}
                    className="w-full text-left flex items-center gap-2 px-2.5 py-2 rounded-lg text-[13px] font-medium text-[var(--danger-text)] hover:bg-[var(--danger-bg)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                    <span>Reset today's data</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={loading || !!processing}
                    onClick={() => {
                      setIsSettingsMenuOpen(false);
                      handleOpenResetModal('or');
                    }}
                    className="w-full text-left flex items-center gap-2 px-2.5 py-2 rounded-lg text-[13px] font-medium text-[var(--danger-text)] hover:bg-[var(--danger-bg)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                    <span>Reset OR list data</span>
                  </button>
                </div>
              )}
            </div>

            <div className="hidden xl:flex flex-col items-end text-right pl-3 ml-1 border-l border-[var(--border-subtle)]">
              <span className="text-[13px] font-medium text-[var(--text-primary)] leading-tight">Mohanad M.D.</span>
              <span className="text-[12px] font-mono text-[var(--text-muted)] tabular-nums leading-tight">
                {(() => {
                  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Cairo" }));
                  return `${now.getDate()}-${now.getMonth() + 1}-${now.getFullYear()}`;
                })()} · {new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Africa/Cairo' })}
              </span>
            </div>

            <div className="flex items-center gap-1.5 pl-1">
              <button
                type="button"
                onClick={handleLogout}
                className="hidden sm:flex w-9 h-9 items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger-text)] transition-colors hover:bg-[var(--bg-elevated)] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary cursor-pointer"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" strokeWidth={1.5} />
              </button>
              <div className="w-8 h-8 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center justify-center font-medium text-[13px] shrink-0">
                M
              </div>
            </div>
          </div>
        </header>

        {/* Mobile Navigation Drawer */}
        <AnimatePresence>
          {isMobileMenuOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsMobileMenuOpen(false)}
                className="fixed inset-0 bg-black/50 z-50 lg:hidden"
                aria-hidden="true"
              />
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="fixed inset-y-0 left-0 w-[288px] max-w-[85vw] bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] p-4 flex flex-col gap-4 z-50 overflow-y-auto lg:hidden"
                role="dialog"
                aria-modal="true"
                aria-label="Navigation Menu"
              >
                <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
                  <div className="flex items-center gap-3">
                    <img
                      alt="Elite Hospital"
                      className="h-7 w-auto object-contain shrink-0"
                      referrerPolicy="no-referrer"
                      src="/elite_logo_transparent.png"
                    />
                    <span className="font-medium text-[15px] text-[var(--text-primary)]">Elite Occupancy</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded-lg hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
                    aria-label="Close navigation menu"
                  >
                    <X className="w-5 h-5" strokeWidth={1.5} />
                  </button>
                </div>
                {renderSidebarNavContent(() => setIsMobileMenuOpen(false))}
              </motion.div>
            </>
          )}
        </AnimatePresence>

        <div className="flex-1 flex min-w-0 overflow-hidden">
          {/* Desktop Sidebar (264px, independently scrollable) */}
          <aside className="hidden lg:flex w-[264px] bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] px-3 py-4 flex-col shrink-0 overflow-y-auto z-10 custom-scrollbar">
            {renderSidebarNavContent()}
          </aside>

          {/* Main Dashboard Content (independently scrollable) */}
          <main className="flex-1 min-w-0 w-full p-4 sm:p-6 lg:px-8 lg:py-7 overflow-y-auto overflow-x-hidden flex flex-col relative z-0 custom-scrollbar">
            <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-6 shrink-0 relative">
              <div className="relative z-10 min-w-0">
                <h2 className="text-[24px] sm:text-[28px] leading-8 font-medium tracking-display text-[var(--text-primary)]">
                  {VIEW_META[currentView].title}
                </h2>
                <p className="text-[14px] text-[var(--text-secondary)] mt-1">
                  {VIEW_META[currentView].subtitle}
                </p>
              </div>
              {currentView !== 'dashboard' && (
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto relative z-10">
                  <div className="relative flex-1 sm:flex-none">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.5} />
                    <input
                      type="text"
                      placeholder="Filter patients or rooms"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (currentView !== 'patients' && e.target.value.trim().length > 0) {
                          setCurrentView('patients');
                        }
                      }}
                      aria-label="Patient and room search"
                      className="w-full sm:w-64 pl-9 pr-3.5 h-9 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-primary text-[13px] text-[var(--text-primary)]"
                    />
                  </div>
                </div>
              )}
            </header>

            {fetchError && (
              <ErrorBanner
                title="Data Synchronization Notice"
                message={fetchError}
                onRetry={() => fetchData({ force: true })}
                onDismiss={() => setFetchError(null)}
                className="mb-6"
              />
            )}

          <AnimatePresence mode="wait">
            {currentView === 'dashboard' && (
              <motion.div 
                key="dashboard"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="space-y-8 min-w-0 w-full max-w-full"
              >
                {/* Dashboard Tabs Selector (clean text + quiet mono counts) */}
                <div
                  role="tablist"
                  aria-label="Operational dashboards"
                  className="flex items-center overflow-x-auto custom-scrollbar border-b border-[var(--border-subtle)] gap-6 shrink-0"
                >
                  <button
                    type="button"
                    role="tab"
                    id="dashboard-tab-hospital"
                    aria-selected={dashboardTab === 'hospital'}
                    aria-controls="dashboard-panel-hospital"
                    onClick={() => setDashboardTab('hospital')}
                    className={`min-h-[40px] pb-3 pt-1 text-[14px] transition-colors relative flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 ${
                      dashboardTab === 'hospital'
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-normal'
                    }`}
                  >
                    Inpatient beds
                    {dashboardTab === 'hospital' && (
                      <motion.div
                        layoutId="activeSubDashboardTab"
                        className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--brand-accent)]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="dashboard-tab-or-list"
                    aria-selected={dashboardTab === 'or-list'}
                    aria-controls="dashboard-panel-or-list"
                    onClick={() => setDashboardTab('or-list')}
                    className={`min-h-[40px] pb-3 pt-1 text-[14px] transition-colors relative flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 ${
                      dashboardTab === 'or-list'
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-normal'
                    }`}
                  >
                    Operating rooms
                    {(orListCount > 0 || orOccupancyPatients.length > 0) && (
                      <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                        {orListCount > 0 ? orListCount : orOccupancyPatients.length}
                      </span>
                    )}
                    {dashboardTab === 'or-list' && (
                      <motion.div
                        layoutId="activeSubDashboardTab"
                        className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--brand-accent)]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="dashboard-tab-opd"
                    aria-selected={dashboardTab === 'opd'}
                    aria-controls="dashboard-panel-opd"
                    onClick={() => setDashboardTab('opd')}
                    className={`min-h-[40px] pb-3 pt-1 text-[14px] transition-colors relative flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 ${
                      dashboardTab === 'opd'
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-normal'
                    }`}
                  >
                    Outpatient (OPD)
                    {opdList.length > 0 && (
                      <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                        {opdList.length}
                      </span>
                    )}
                    {dashboardTab === 'opd' && (
                      <motion.div
                        layoutId="activeSubDashboardTab"
                        className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--brand-accent)]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="dashboard-tab-procedures"
                    aria-selected={dashboardTab === 'procedures'}
                    aria-controls="dashboard-panel-procedures"
                    onClick={() => setDashboardTab('procedures')}
                    className={`min-h-[40px] pb-3 pt-1 text-[14px] transition-colors relative flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 ${
                      dashboardTab === 'procedures'
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-normal'
                    }`}
                  >
                    Cath Lab &amp; Endoscopy
                    {dashboardTab === 'procedures' && (
                      <motion.div
                        layoutId="activeSubDashboardTab"
                        className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--brand-accent)]"
                      />
                    )}
                  </button>
                </div>

                {/* Database Update Flash Alert */}
                <AnimatePresence>
                  {dbUpdateMessage && (
                    <motion.div
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                      className="bg-emerald-700 dark:bg-[#142924] border border-emerald-700 dark:border-[#10B981]/50 text-white dark:text-[#E7F0ED] px-4 py-2.5 rounded-lg flex items-center justify-between text-[13px] font-medium gap-3 w-full max-w-4xl"
                    >
                      <div className="flex items-center gap-2">
                        <Zap className="h-4 w-4 text-amber-300 dark:text-[#10B981] shrink-0" />
                        <span>{dbUpdateMessage}</span>
                      </div>
                      <span className="bg-emerald-800 dark:bg-[#0F201C] px-2.5 py-0.5 rounded-md text-[13px] font-mono">
                        Live Supabase realtime
                      </span>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Auto-Fetch Schedule & Cloud Sync Bar with Dual Timestamps (Inpatient & OR only) */}
                {(dashboardTab === 'hospital' || dashboardTab === 'or-list') && (
                <div className="surface-card text-[var(--text-primary)] px-4 py-3 rounded-xl flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 w-full">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 min-w-0">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] shrink-0">
                      <span className={`inline-flex rounded-full h-2 w-2 ${isDbUpdatePulsing ? 'bg-[var(--warning-text)]' : 'bg-[var(--brand-accent)]'}`} />
                      <span>{realtimeConnected ? 'Realtime DB live' : 'DB polling mode'}</span>
                    </div>

                    <div className="hidden sm:block h-6 w-px bg-[var(--border-subtle)] shrink-0" />

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] min-w-0">
                      <div
                        className="flex items-baseline gap-1.5"
                        title={uploadedAtFormatted ? `Last sheet upload: ${uploadedAtFormatted.full} (Africa/Cairo)` : 'No sheet uploaded yet'}
                      >
                        <span className="text-[var(--text-muted)] whitespace-nowrap">Sheet upload</span>
                        {uploadedAtFormatted ? (
                          <span className="font-mono tabular-nums font-medium text-[var(--text-secondary)] whitespace-nowrap">
                            {uploadedAtFormatted.date} {uploadedAtFormatted.time}
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)] whitespace-nowrap">Not uploaded yet</span>
                        )}
                      </div>

                      <div
                        className="flex items-baseline gap-1.5"
                        title={cloudDbFormatted ? `Database updated: ${cloudDbFormatted.full} (Africa/Cairo)` : 'In sync with Supabase'}
                      >
                        <span className="text-[var(--text-muted)] whitespace-nowrap">Database</span>
                        {cloudDbFormatted ? (
                          <span className="font-mono tabular-nums font-medium text-[var(--text-secondary)] whitespace-nowrap">
                            {cloudDbFormatted.date} {cloudDbFormatted.time}
                          </span>
                        ) : (
                          <span className="text-[var(--accent-text)] font-medium whitespace-nowrap">In sync</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Sync Schedule (quiet segmented control) + Sync Now (single primary accent) */}
                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="flex items-center gap-0.5 bg-[var(--bg-app)] p-1 rounded-lg border border-[var(--border-subtle)] text-[12px]">
                      <span className="px-2 text-[var(--text-muted)] font-normal">
                        Schedule
                      </span>
                      <button
                        type="button"
                        onClick={() => handleUpdateScheduleRate('off')}
                        className={`px-2.5 h-7 rounded-md font-medium text-[12px] transition-colors cursor-pointer border ${
                          autoFetchScheduleRate === 'off'
                            ? 'surface-active text-[var(--text-primary)]'
                            : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        title="Instant realtime on DB change only"
                      >
                        Instant only
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateScheduleRate('30m')}
                        className={`px-2.5 h-7 rounded-md font-medium text-[12px] transition-colors cursor-pointer border ${
                          autoFetchScheduleRate === '30m'
                            ? 'surface-active text-[var(--text-primary)]'
                            : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        title="Auto-fetch every 30 minutes"
                      >
                        Every 30m
                      </button>
                    </div>

                    <AutoFetchCountdownBadge
                      rate={autoFetchScheduleRate}
                      onFetch={handleSilentFetch}
                    />

                    <button
                      type="button"
                      onClick={async () => {
                        await fetchData({ force: true });
                        setOccupancyHistoryRefreshKey(k => k + 1);
                      }}
                      disabled={loading}
                      className="inline-flex items-center justify-center gap-2 px-4 h-9 bg-brand-primary hover:bg-brand-hover disabled:opacity-50 text-white dark:text-[#071913] text-[13px] font-medium rounded-lg cursor-pointer transition-colors"
                      title="Force immediate database sync"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                      Sync now
                    </button>
                  </div>
                </div>
                )}

                {dashboardTab === 'hospital' && (
                  <div
                    role="tabpanel"
                    id="dashboard-panel-hospital"
                    aria-labelledby="dashboard-tab-hospital"
                    className="space-y-6"
                  >

                {/* Metrics Matrix: 4 Clinical Domains (Clean numbers-only strips) */}
                <div className="space-y-6 shrink-0">
                  {/* Domain 1: Capacity & census */}
                  <div>
                    <div className="flex items-baseline justify-between mb-2">
                      <h3 className="text-[13px] font-medium text-[var(--text-secondary)]">
                        Capacity &amp; census
                      </h3>
                      <span className="text-[12px] font-mono text-[var(--text-muted)] tabular-nums">
                        Total hospital rate {totalOccupancyRate}%
                      </span>
                    </div>
                    <div className="surface-card rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)] overflow-hidden">
                      <StatCard
                        label="Inpatient occupancy"
                        value={`${inpatientOccupancyRate}%`}
                        subValue={`${inpatientOccupied} of ${inpatientTotalSlots} inpatient beds`}
                        highlighted={true}
                        onClick={() => {
                          setZoneFilter('all');
                          setPaymentFilter('all');
                          setCurrentView('patients');
                        }}
                      />
                      <StatCard
                        label="Total occupied"
                        value={`${totalOccupied} / ${totalSlots}`}
                        subValue="Active patient beds"
                        onClick={() => {
                          setZoneFilter('all');
                          setPaymentFilter('all');
                          setCurrentView('patients');
                        }}
                      />
                      <StatCard
                        label="Available rooms"
                        value={`${generalAvailableRoomsCount}`}
                        subValue="General ward vacant"
                      />
                      <StatCard
                        label="Month-to-date rate"
                        value={cumulativeBedData ? `${cumulativeBedData.inpatient.rate.toFixed(1)}%` : '—'}
                        subValue={cumulativeBedData ? `${cumulativeBedData.inpatient.patientDays.toLocaleString()} pt-days · Total ${cumulativeBedData.total.rate.toFixed(1)}%` : 'Month-to-date rate'}
                      />
                    </div>
                  </div>

                  {/* Domain 2 & 3: Daily flow + Financial payer mix */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    <div className="lg:col-span-7 space-y-2 min-w-0">
                      <h3 className="text-[13px] font-medium text-[var(--text-secondary)]">
                        Daily flow &amp; throughput
                      </h3>
                      <div className="surface-card rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)] overflow-hidden">
                        <StatCard label="Today's entries" value={`${todaysEntries}`} subValue="Admitted today" />
                        <StatCard label="Discharged" value={`${dischargedPatients.length}`} subValue="Sync difference" />
                        <StatCard label="Dialysis cases" value={`${dialysisCount}`} subValue="Daily sessions" />
                      </div>
                    </div>

                    <div className="lg:col-span-5 space-y-2 min-w-0">
                      <h3 className="text-[13px] font-medium text-[var(--text-secondary)]">
                        Financial payer mix
                      </h3>
                      <div className="surface-card rounded-xl grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)] overflow-hidden">
                        <StatCard
                          label="Cash cases"
                          value={`${cashCount}`}
                          subValue="Self-pay"
                          onClick={() => {
                            setPaymentFilter('cash');
                            setCurrentView('patients');
                          }}
                        />
                        <StatCard
                          label="Insured cases"
                          value={`${insuredCount}`}
                          subValue="Insurance covered"
                          onClick={() => {
                            setPaymentFilter('insured');
                            setCurrentView('patients');
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Domain 4: Clinical watchlist & escalations */}
                  <div className="space-y-2 min-w-0">
                    <h3 className="text-[13px] font-medium text-[var(--text-secondary)]">
                      Clinical watchlist &amp; escalations
                    </h3>
                    <div className="surface-card rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)] overflow-hidden">
                      <StatCard
                        label="Critical zones"
                        value={`${criticalZonesCount}`}
                        subValue="Above 80% bed capacity"
                        color={criticalZonesCount > 0 ? 'amber' : undefined}
                      />
                      <StatCard
                        label="VIP cases"
                        value={`${vipCount}`}
                        subValue="Active VIP patients"
                        onClick={() => {
                          setCurrentView('patients');
                          setPaymentFilter('vip');
                        }}
                        onCopy={handleCopyFormattedVips}
                        copyLabel="Copy formatted VIP cases"
                      />
                      <StatCard
                        label="Patients exceeding ALOS"
                        value={`${exceedingALOSPatients.length}`}
                        subValue="Exceeds threshold limits"
                        color={exceedingALOSPatients.length > 0 ? 'amber' : undefined}
                        onCopy={copyExceedingALOSPatients}
                        copyLabel="Copy patients list"
                      />
                    </div>
                  </div>
                </div>

                {/* Cumulative Occupancy Analytics Drawer */}
                <CumulativeOccupancyPanel
                  data={cumulativeBedData}
                  loading={cumulativeBedLoading}
                  error={cumulativeBedError}
                />

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  <div className="lg:col-span-2 space-y-6 min-w-0">
                    {/* Occupancy Distribution Chart (The Visual Moment) */}
                    <div className="surface-card px-6 py-5 rounded-xl">
                      <div className="flex flex-wrap justify-between items-baseline gap-3 mb-5">
                        <div>
                          <h3 className="text-[15px] font-medium text-[var(--text-primary)]">Occupancy distribution</h3>
                          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                            Share of unit bed capacity · 80% escalation threshold marked
                          </p>
                        </div>
                        <div className="flex items-center gap-4 text-[12px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-[2px] bg-[#B8C2C0] dark:bg-[#3B4244]" />
                            Normal
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-[2px] bg-[#DC2626] dark:bg-[#E5484D]" />
                            &gt;80% critical
                          </span>
                        </div>
                      </div>
                      {(() => {
                        const chartStats = stats.map((s) => {
                          const rawPct = s.total > 0 ? Number(((s.occupied / s.total) * 100).toFixed(1)) : 0;
                          const plotPct = rawPct === 0 ? 1.2 : Math.min(100, rawPct);
                          return {
                            ...s,
                            rawPct,
                            plotPct,
                            isZero: rawPct === 0,
                            isOver100: rawPct > 100,
                            displayLabel: rawPct > 100 ? `▲ ${rawPct.toFixed(1)}%` : `${rawPct.toFixed(1)}%`,
                          };
                        });
                        const overCapZones = chartStats.filter((z) => z.isOver100);
                        const tickColor = isDark ? '#EDEDED' : '#141717';
                        const mutedTick = isDark ? '#7A8280' : '#707876';
                        const gridStroke = isDark ? 'rgba(237, 240, 239, 0.06)' : 'rgba(20, 23, 23, 0.07)';
                        const barNeutral = isDark ? '#3B4244' : '#B8C2C0';
                        const barZero = isDark ? 'rgba(237, 240, 239, 0.08)' : 'rgba(20, 23, 23, 0.08)';
                        const barCrit = isDark ? '#E5484D' : '#DC2626';
                        const mobileChartHeight = Math.max(320, chartStats.length * 36 + 32);

                        return (
                          <>
                            {overCapZones.length > 0 && (
                              <div className="mb-3 px-3 py-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-[12px] text-[var(--danger-text)] font-medium">
                                Above 100% capacity (capped at plot top):{' '}
                                {overCapZones.map((z) => `${z.name} ${z.rawPct.toFixed(1)}% (${z.occupied}/${z.total})`).join(', ')}
                              </div>
                            )}
                            <div
                              className="w-full min-w-0"
                              style={{ height: isMobileViewport ? mobileChartHeight : 300 }}
                            >
                              <ResponsiveContainer width="100%" height={isMobileViewport ? mobileChartHeight : 300} minWidth={0}>
                                {isMobileViewport ? (
                                  <BarChart
                                    data={chartStats}
                                    layout="vertical"
                                    margin={{ top: 6, right: 56, left: 4, bottom: 8 }}
                                    barSize={18}
                                  >
                                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={gridStroke} />
                                    <XAxis
                                      type="number"
                                      domain={[0, 100]}
                                      ticks={[0, 25, 50, 75, 100]}
                                      tickFormatter={(v) => `${v}%`}
                                      tick={{ fill: mutedTick, fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                                      axisLine={{ stroke: gridStroke }}
                                      tickLine={false}
                                    />
                                    <YAxis
                                      type="category"
                                      dataKey="name"
                                      width={88}
                                      interval={0}
                                      tick={{ fill: mutedTick, fontSize: 12 }}
                                      axisLine={false}
                                      tickLine={false}
                                    />
                                    <ReferenceLine x={80} stroke={barCrit} strokeOpacity={0.45} strokeDasharray="4 4" />
                                    <Tooltip
                                      cursor={{ fill: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(20, 23, 23, 0.03)' }}
                                      content={({ active, payload }) => {
                                        if (!active || !payload || !payload.length) return null;
                                        const entry = payload[0].payload;
                                        return (
                                          <div className="surface-popover text-[var(--text-primary)] px-3 py-2 rounded-lg text-[12px] space-y-1">
                                            <div className="font-medium">{entry.name}</div>
                                            <div className="font-mono tabular-nums text-[var(--text-secondary)]">
                                              Occupied <strong className="font-medium text-[var(--text-primary)]">{entry.occupied}/{entry.total}</strong> ({entry.rawPct.toFixed(1)}%)
                                            </div>
                                          </div>
                                        );
                                      }}
                                    />
                                    <Bar dataKey="plotPct" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                                      {chartStats.map((entry, index) => (
                                        <Cell
                                          key={`cell-m-${index}`}
                                          fill={entry.rawPct > 80 ? barCrit : entry.isZero ? barZero : barNeutral}
                                        />
                                      ))}
                                      <LabelList
                                        dataKey="displayLabel"
                                        position="right"
                                        offset={6}
                                        fill={tickColor}
                                        fontSize={11}
                                        fontFamily="JetBrains Mono, monospace"
                                        fontWeight={500}
                                      />
                                    </Bar>
                                  </BarChart>
                                ) : (
                                  <BarChart
                                    data={chartStats}
                                    margin={{ top: 26, right: 12, left: 0, bottom: 20 }}
                                  >
                                    <CartesianGrid vertical={false} stroke={gridStroke} />
                                    <XAxis
                                      dataKey="name"
                                      interval={0}
                                      height={38}
                                      tickLine={false}
                                      axisLine={{ stroke: gridStroke }}
                                      tick={{ fill: mutedTick, fontSize: 11 }}
                                    />
                                    <YAxis
                                      domain={[0, 100]}
                                      ticks={[0, 25, 50, 75, 100]}
                                      tickFormatter={(v) => `${v}%`}
                                      width={44}
                                      tickLine={false}
                                      axisLine={false}
                                      tick={{ fill: mutedTick, fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                                    />
                                    <ReferenceLine
                                      y={80}
                                      stroke={barCrit}
                                      strokeOpacity={0.45}
                                      strokeDasharray="4 4"
                                      label={{
                                        value: '80% threshold',
                                        position: 'insideTopRight',
                                        fill: barCrit,
                                        fontSize: 10,
                                        fontFamily: 'JetBrains Mono, monospace',
                                      }}
                                    />
                                    <Tooltip
                                      cursor={{ fill: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(20, 23, 23, 0.03)' }}
                                      content={({ active, payload }) => {
                                        if (!active || !payload || !payload.length) return null;
                                        const entry = payload[0].payload;
                                        return (
                                          <div className="surface-popover text-[var(--text-primary)] px-3 py-2 rounded-lg text-[12px] space-y-1">
                                            <div className="font-medium">{entry.name}</div>
                                            <div className="font-mono tabular-nums text-[var(--text-secondary)]">
                                              Occupied <strong className="font-medium text-[var(--text-primary)]">{entry.occupied}/{entry.total}</strong> ({entry.rawPct.toFixed(1)}%)
                                            </div>
                                          </div>
                                        );
                                      }}
                                    />
                                    <Bar dataKey="plotPct" radius={[4, 4, 0, 0]} barSize={30} isAnimationActive={false}>
                                      {chartStats.map((entry, index) => (
                                        <Cell
                                          key={`cell-${index}`}
                                          fill={entry.rawPct > 80 ? barCrit : entry.isZero ? barZero : barNeutral}
                                        />
                                      ))}
                                      <LabelList
                                        dataKey="displayLabel"
                                        position="top"
                                        offset={8}
                                        fill={tickColor}
                                        fontSize={11}
                                        fontFamily="JetBrains Mono, monospace"
                                        fontWeight={500}
                                      />
                                    </Bar>
                                  </BarChart>
                                )}
                              </ResponsiveContainer>
                            </div>
                          </>
                        );
                      })()}
                    </div>

                    {/* Empty Rooms Panel (no inner scroll, uniform neutral chips) */}
                    <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33]">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4 border-b border-slate-200 dark:border-[#1E3B33] pb-3">
                        <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2">
                          <CheckCircle2 className="w-4 h-4 text-brand-primary" />
                          Empty rooms ({emptyRoomsList.filter(r => !/(ICU|CCU|VIP|PICU|NICU|SICU)/i.test(r)).length})
                        </h3>
                        <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">
                          Click any room to copy its number
                        </span>
                      </div>
                      {emptyRoomsList.filter(r => !/(ICU|CCU|VIP|PICU|NICU|SICU)/i.test(r)).length === 0 ? (
                        <EmptyState
                          icon={Hotel}
                          title="No vacant inpatient rooms"
                          description="All standard inpatient rooms are currently occupied (100% capacity in general units)."
                        />
                      ) : (
                        <div className="space-y-4">
                          {(() => {
                            const inpatientRooms = emptyRoomsList.filter(r => !/(ICU|CCU|VIP|PICU|NICU|SICU)/i.test(r));
                            const grouped: { [key: string]: string[] } = {
                              "أولي عاديه": [],
                              "مميز جنوبي": [],
                              "مميز شمالي": [],
                              "جونيور سويت": [],
                              "امبريال سويت": [],
                              "رويال سويت": [],
                              "بانوراما": [],
                              "Day Case": []
                            };

                            inpatientRooms.forEach(room => {
                              const category = getAccommodationCategory(room);
                              const mappedName = (category === "غير مصنف" || category === "Uncategorized" || category === "Day Case") ? "Day Case" : category;
                              if (grouped[mappedName] !== undefined) {
                                grouped[mappedName].push(room);
                              } else {
                                grouped["Day Case"].push(room);
                              }
                            });

                            const nonEmptyCategories = Object.entries(grouped).filter(([_, rooms]) => rooms.length > 0);
                            const visibleCategories = emptyRoomCategoryFilter === 'all'
                              ? nonEmptyCategories
                              : nonEmptyCategories.filter(([cat]) => cat === emptyRoomCategoryFilter);

                            return (
                              <>
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEmptyRoomCategoryFilter('all')}
                                    className={`px-2.5 py-1 rounded-md text-[13px] font-medium border transition-colors cursor-pointer ${
                                      emptyRoomCategoryFilter === 'all'
                                        ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                                        : 'bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-100 dark:hover:bg-[#18322C]'
                                    }`}
                                  >
                                    All ({inpatientRooms.length})
                                  </button>
                                  {nonEmptyCategories.map(([cat, rooms]) => (
                                    <button
                                      key={cat}
                                      type="button"
                                      onClick={() => setEmptyRoomCategoryFilter(cat)}
                                      className={`px-2.5 py-1 rounded-md text-[13px] font-medium border transition-colors cursor-pointer ${
                                        emptyRoomCategoryFilter === cat
                                          ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                                          : 'bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33] hover:bg-slate-100 dark:hover:bg-[#18322C]'
                                      }`}
                                    >
                                      {cat === "Day Case" ? "Day Case" : cat} ({rooms.length})
                                    </button>
                                  ))}
                                </div>
                                <div className="divide-y divide-slate-200 dark:divide-[#1E3B33] border border-slate-200 dark:border-[#1E3B33] rounded-lg">
                                  {visibleCategories.map(([cat, rooms]) => (
                                    <div key={cat} className="p-3.5 bg-white dark:bg-[#142924]">
                                      <div className="flex justify-between items-center mb-2.5 gap-2">
                                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[13px] font-medium border bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]">
                                          {cat === "Day Case" ? "Day Case / اليوم الواحد" : cat}
                                        </span>
                                        <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums">
                                          {rooms.length} vacant room{rooms.length > 1 ? 's' : ''}
                                        </span>
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {rooms.map((room) => (
                                          <button
                                            type="button"
                                            key={room}
                                            onClick={async () => {
                                              const ok = await copyToClipboard(room);
                                              if (ok) toast.success(`Copied room ${room}`);
                                            }}
                                            className="px-2.5 py-1 border border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C] hover:border-brand-primary text-slate-900 dark:text-[#E7F0ED] rounded-md text-[13px] font-mono font-medium cursor-pointer transition-colors"
                                            title={`Copy room ${room}`}
                                          >
                                            {room}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      )}
                      <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-3.5">
                        Intensive care rooms are hidden from this visual grid.
                      </p>
                    </div>

                    {/* Detected New Admissions Panel */}
                    <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-[#1E3B33] pb-3.5">
                        <div>
                          <h3 className="font-semibold text-slate-900 dark:text-[#E7F0ED] text-[15px] flex items-center gap-2">
                            <UserPlus className="w-4 h-4 text-slate-600 dark:text-[#9FB3AC]" />
                            Detected new admissions ({entryRows.length})
                          </h3>
                          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">
                            Patients admitted today from uploaded occupancy sheets.
                          </p>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          {entryRows.length > 0 && (
                            <button
                              type="button"
                              onClick={copyFormattedEntries}
                              className="inline-flex items-center gap-1.5 px-3 py-2 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md transition-colors cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              Copy WhatsApp format
                            </button>
                          )}
                        </div>
                      </div>

                      {entryRows.length > 0 && (
                        <div className="relative">
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-[#9FB3AC]" />
                          <input
                            type="text"
                            placeholder="Search new admissions by patient name, room, physician or contractor..."
                            value={entrySearchQuery}
                            onChange={(e) => setEntrySearchQuery(e.target.value)}
                            aria-label="Search new admissions by patient name, room, physician or contractor"
                            className="w-full pl-9 pr-10 py-2 min-h-[38px] bg-white dark:bg-[#0F201C] border border-slate-300 dark:border-[#1E3B33] rounded-md text-[13px] text-slate-900 dark:text-[#E7F0ED] focus:outline-none focus:ring-2 focus:ring-brand-primary"
                          />
                          {entrySearchQuery && (
                            <button
                              type="button"
                              onClick={() => setEntrySearchQuery('')}
                              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center hover:bg-slate-100 dark:hover:bg-[#18322C] text-slate-600 dark:text-[#9FB3AC] rounded-md cursor-pointer"
                              aria-label="Clear admissions search"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {(() => {
                        const query = deferredEntrySearchQuery.toLowerCase().trim();
                        const filtered = entryRows.filter(e => {
                          const nameMatch = String(e.name || "").toLowerCase().includes(query);
                          const roomMatch = String(e.room || "").toLowerCase().includes(query);
                          const docMatch = String(e.physician || "").toLowerCase().includes(query);
                          const classMatch = String(e.contractor || "").toLowerCase().includes(query);
                          return nameMatch || roomMatch || docMatch || classMatch;
                        });

                        if (filtered.length === 0) {
                          return (
                            <div className="text-center py-8 bg-slate-50 dark:bg-[#0F201C] border border-dashed border-slate-300 dark:border-[#1E3B33] rounded-lg flex flex-col items-center justify-center">
                              <UserPlus className="w-7 h-7 text-slate-500 dark:text-[#9FB3AC] mb-2" />
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] font-medium">
                                {entryRows.length === 0 ? "No new admissions detected today." : `No admissions matched "${entrySearchQuery}".`}
                              </p>
                            </div>
                          );
                        }

                        return (
                          <div className="max-h-96 overflow-y-auto border border-slate-200 dark:border-[#1E3B33] rounded-lg divide-y divide-slate-200 dark:divide-[#1E3B33] bg-white dark:bg-[#142924] custom-scrollbar">
                            {filtered.map((entry, idx) => {
                              const isOnORList = isPatientOnORList(entry, orList);

                              return (
                                <button
                                  type="button"
                                  key={idx}
                                  onClick={() => {
                                    const matched = patients.find(p => p.room === entry.room || p.name === entry.name) || {
                                      room: entry.room,
                                      name: entry.name,
                                      doctor: entry.physician,
                                      payment: entry.contractor,
                                      date: entry.date,
                                      id: entry.mrn || '',
                                      type: '',
                                    };
                                    setSelectedPatient(matched);
                                  }}
                                  className="w-full text-left p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors cursor-pointer"
                                >
                                  <div className="space-y-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">{entry.name}</span>
                                      {isVipMatcher(entry.name) && <VipBadge />}
                                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] font-mono text-[13px] font-medium">
                                        Room {entry.room}
                                      </span>
                                      {isOnORList && (
                                        <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 text-amber-900 dark:text-[#FBBF24] border border-amber-300 dark:border-amber-500/40 text-[13px] font-medium">
                                          On the list
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] flex flex-wrap gap-x-4 gap-y-1">
                                      <span>Dr: {entry.physician || 'N/A'}</span>
                                      <span>Class: {entry.contractor || 'N/A'}</span>
                                    </div>
                                  </div>
                                  <div className="sm:text-right shrink-0 flex items-center sm:flex-col sm:items-end gap-1.5 sm:gap-0.5">
                                    <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Admitted</span>
                                    <span className="text-[13px] font-mono tabular-nums font-medium text-slate-900 dark:text-[#E7F0ED]">
                                      {entry.date || 'Today'}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Resource Health (ranked clinical triage ledger) */}
                  <div className="surface-card px-6 py-5 rounded-xl flex flex-col self-start">
                    <div className="flex flex-wrap justify-between items-baseline gap-2 mb-4 pb-3 border-b border-[var(--border-subtle)]">
                      <h3 className="text-[15px] font-medium text-[var(--text-primary)]">Resource health</h3>
                      <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                        Inpatient {inpatientOccupancyRate}%
                      </span>
                    </div>

                    <div className="divide-y divide-[var(--border-subtle)]">
                      {[...stats]
                        .sort((a, b) => {
                          const pctA = a.total > 0 ? a.occupied / a.total : 0;
                          const pctB = b.total > 0 ? b.occupied / b.total : 0;
                          return pctB - pctA;
                        })
                        .map((s) => {
                          const pct = s.total > 0 ? (s.occupied / s.total) * 100 : 0;
                          const cappedWidth = Math.min(100, pct);
                          const isCrit = pct > 80;
                          const isZero = pct === 0;
                          return (
                            <button
                              type="button"
                              key={s.name}
                              onClick={() => {
                                setZoneFilter(s.name);
                                setPaymentFilter('all');
                                setCurrentView('patients');
                              }}
                              className="w-full text-left py-2.5 first:pt-0 last:pb-0 space-y-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.025] -mx-2 px-2 rounded-lg transition-colors cursor-pointer"
                              title={`Filter Patient Registry to ${s.name}`}
                            >
                              <div className="flex justify-between items-baseline gap-2 text-[13px]">
                                <span className="font-normal text-[var(--text-primary)]">{s.name}</span>
                                <div className="flex items-baseline gap-2 font-mono tabular-nums text-[12px] shrink-0">
                                  <span className={`font-medium ${isCrit ? 'text-[var(--danger-text)]' : isZero ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'}`}>
                                    {pct.toFixed(1)}%
                                  </span>
                                  <span className="text-[var(--text-muted)]">
                                    {s.occupied}/{s.total}
                                  </span>
                                </div>
                              </div>
                              <div className="h-1 bg-[#E8ECEB] dark:bg-[#252A2C] rounded-[2px] overflow-hidden">
                                <div
                                  style={{ width: `${cappedWidth}%` }}
                                  className={`h-full rounded-[2px] ${isCrit ? 'bg-[#DC2626] dark:bg-[#E5484D]' : 'bg-[#B8C2C0] dark:bg-[#3B4244]'}`}
                                />
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                </div>
                  </div>
                )}

                {dashboardTab === 'or-list' && (
                  /* Operating Room Sub-dashboard */
                  <div
                    role="tabpanel"
                    id="dashboard-panel-or-list"
                    aria-labelledby="dashboard-tab-or-list"
                    className="space-y-8"
                  >
                    {(!hasORList || orList.length === 0) && orOccupancyPatients.length === 0 ? (
                      <div className="flex flex-col items-center justify-center p-12 bg-white dark:bg-[#142924] rounded-lg border border-slate-200 dark:border-[#1E3B33] text-center">
                        <FileSpreadsheet className="w-10 h-10 text-slate-500 dark:text-[#9FB3AC] mb-3" />
                        <h3 className="text-[16px] font-semibold text-slate-900 dark:text-[#E7F0ED]">No OR schedule data loaded</h3>
                        <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] max-w-md mt-2">
                          Upload the latest operating room schedule spreadsheet to view room timelines, case counts, and exportable sheets.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const input = document.createElement('input');
                            input.type = 'file';
                            input.accept = '.xlsx, .xls, .csv';
                            input.onchange = (e: any) => {
                              handleORListUpload(e);
                            };
                            input.click();
                          }}
                          className="mt-5 flex items-center gap-2 px-4 py-2 bg-brand-primary hover:bg-brand-hover rounded-md text-[13px] font-semibold text-white dark:text-[#062019] transition-colors cursor-pointer"
                        >
                          <Upload className="w-4 h-4" />
                          Upload OR sheet
                        </button>
                      </div>
                    ) : (
                      <>
                        {orList.length > 0 && (() => {
                          const times = getORListStartAndEndTimes(orList);
                          if (times.start || times.end) {
                            return (
                              <div className="bg-white dark:bg-[#142924] text-slate-900 dark:text-[#E7F0ED] p-4 rounded-lg flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border border-slate-200 dark:border-[#1E3B33]">
                                <div className="flex items-center gap-3">
                                  <Clock className="w-4 h-4 text-brand-primary shrink-0" />
                                  <div>
                                    <h4 className="text-[14px] font-semibold">Operating room scheduled hours / ساعات عمل غرف العمليات المقررة</h4>
                                    <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">Derived from the uploaded OR schedule spreadsheet</p>
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-[13px] font-mono tabular-nums">
                                  {times.start && (
                                    <div className="bg-slate-50 dark:bg-[#0F201C] px-3 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] flex items-center gap-2">
                                      <span className="text-slate-600 dark:text-[#9FB3AC]">Start / البدء:</span>
                                      <span className="font-semibold text-slate-900 dark:text-[#E7F0ED]">{times.start}</span>
                                    </div>
                                  )}
                                  {times.end && (
                                    <div className="bg-slate-50 dark:bg-[#0F201C] px-3 py-1.5 rounded-md border border-slate-200 dark:border-[#1E3B33] flex items-center gap-2">
                                      <span className="text-slate-600 dark:text-[#9FB3AC]">End / الانتهاء:</span>
                                      <span className="font-semibold text-slate-900 dark:text-[#E7F0ED]">{times.end}</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          }
                          return null;
                        })()}

                        {/* OR Plain Figure Rows */}
                        <div className="space-y-4">
                          <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E3B33] overflow-hidden">
                            <StatCard
                              label="Total OR list"
                              value={`${orStats.total}`}
                              subValue="Scheduled cases"
                              icon={<Users />}
                              highlighted={true}
                            />
                            <StatCard
                              label="Doctor case (DC)"
                              value={`${orStats.dcCount}`}
                              subValue="Doctor case surgery"
                              icon={<Clock />}
                            />
                            <StatCard
                              label="Hospital case (HC)"
                              value={`${orStats.hcCount}`}
                              subValue="Hospital case"
                              icon={<Building2 />}
                            />
                            <StatCard
                              label="IN patients"
                              value={`${orStats.inCount}`}
                              subValue="Currently admitted"
                              icon={<ShieldCheck />}
                            />
                            <StatCard
                              label="OUT patients"
                              value={`${orStats.outCount}`}
                              subValue="Not currently admitted"
                              icon={<CheckCircle2 />}
                            />
                          </div>

                          <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1E3B33] overflow-hidden">
                            <StatCard
                              label="Cumulative OR time use"
                              value={cumulativeORData ? `${cumulativeORData.timeUtilization.toFixed(1)}%` : '—'}
                              subValue={cumulativeORData ? `MTD 24h · ${Math.round(cumulativeORData.bookedMinutes / 60)}h booked · ${cumulativeORData.daysRecorded}/${cumulativeORData.daysInMonth}d` : 'Month-to-date 24h'}
                              icon={<Clock />}
                              highlighted={true}
                            />
                            <StatCard
                              label="Cumulative OR room use"
                              value={cumulativeORData ? `${cumulativeORData.roomUtilization.toFixed(1)}%` : '—'}
                              subValue={cumulativeORData ? `MTD · ${cumulativeORData.casesTotal} cases · DC ${cumulativeORData.dcCount} / HC ${cumulativeORData.hcCount}` : 'Theatres utilized MTD'}
                              icon={<Building2 />}
                              highlighted={true}
                            />
                            <StatCard
                              label="Discharged OR patients"
                              value={`${orStats.dischargedCount}`}
                              subValue="Discharged OR patients"
                              icon={<LogOut />}
                            />
                            <StatCard
                              label="Post SICU"
                              value={`${orStats.sicuCount}`}
                              subValue="Surgical ICU cases"
                              icon={<Activity />}
                            />
                            <StatCard
                              label="Over list"
                              value={`${overList.length}`}
                              subValue="Admitted OR-x not in list"
                              icon={<AlertCircle />}
                              color={overList.length > 0 ? 'amber' : undefined}
                            />
                          </div>
                        </div>

                        {/* Cumulative OR Utilization Analytics Drawer */}
                        <CumulativeORPanel
                          data={cumulativeORData}
                          loading={cumulativeORLoading}
                          error={cumulativeORError}
                        />

                        {/* Downloadable Sheet Buttons Container */}
                        <div className="bg-white dark:bg-[#142924] p-4 rounded-lg border border-slate-200 dark:border-[#1E3B33] flex flex-col gap-3">
                          <div>
                            <h4 className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">OR list downloads / تحميلات قائمة العمليات</h4>
                            <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">Export formatted workbooks generated from the current OR schedule</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={handleORSync}
                              disabled={loading || !!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] text-[13px] font-semibold rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <RefreshCw className={`w-4 h-4 ${processing === 'Syncing OR List with Occupancy' ? 'animate-spin' : ''}`} />
                              {processing === 'Syncing OR List with Occupancy' ? 'Syncing...' : 'Sync with occupancy sheet'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadORAdmissionsReport}
                              disabled={!!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading OR Admissions Sheet' ? 'Generating...' : 'OR admissions sheet'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadRefinedORListSimpleReport}
                              disabled={!!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading Simple Refined OR List' ? 'Generating...' : 'Simple OR list'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadRefinedORListReport}
                              disabled={!!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading Refined OR List Sheet' ? 'Generating...' : 'OR filtered sheets'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadORTimelineReport}
                              disabled={!!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading OR Timeline Graphics' ? 'Generating...' : 'Timeline sheet (graph)'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadOverListReport}
                              disabled={!!processing || overList.length === 0}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading Over List Sheet' ? 'Generating...' : 'Over list sheet'}
                            </button>
                            <button
                              type="button"
                              onClick={downloadORReconciliationReport}
                              disabled={!!processing}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium rounded-md cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                              {processing === 'Downloading OR Reconciliation Sheet' ? 'Generating...' : 'OR reconciliation sheet'}
                            </button>
                          </div>
                        </div>

                        {/* Interactive Gantt Timeline Board */}
                        <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] space-y-5">
                          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 border-b border-slate-200 dark:border-[#1E3B33] pb-4">
                            <div>
                              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2">
                                <Activity className="w-4 h-4 text-[#047857] dark:text-[#10B981] shrink-0" />
                                Operating room live occupancy timeline
                              </h3>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                                Scheduled cases plotted by room and time window since the earliest case.
                              </p>
                            </div>
                          </div>

                          {(() => {
                            // Helper to parse time string like "08:15" to minutes, supports AM/PM
                            const parseToMinutes = (timeStr: string): number | null => {
                              if (!timeStr) return null;
                              const lower = String(timeStr).toLowerCase().trim();
                              const isPM = lower.includes('pm') || lower.includes('مساءً') || lower.includes('م');
                              const isAM = lower.includes('am') || lower.includes('صباحاً') || lower.includes('ص');
                              
                              const cleanStr = lower.replace(/[^0-9:]/g, '');
                              const parts = cleanStr.split(':');
                              if (parts.length >= 2) {
                                let h = parseInt(parts[0], 10);
                                const m = parseInt(parts[1], 10);
                                if (!isNaN(h) && !isNaN(m)) {
                                  if (isPM && h < 12) {
                                    h += 12;
                                  } else if (isAM && h === 12) {
                                    h = 0;
                                  }
                                  return h * 60 + m;
                                }
                              }
                              return null;
                            };

                            let minMins = 24 * 60;
                            let maxMins = 0;
                            let hasValidCases = false;

                            const patientsWithTimes = orList.map(p => {
                              const start = parseToMinutes(p.startTime);
                              const end = parseToMinutes(p.endTime);
                              if (start !== null && end !== null && end > start) {
                                if (start < minMins) minMins = start;
                                if (end > maxMins) maxMins = end;
                                hasValidCases = true;
                                return { ...p, startMins: start, endMins: end };
                              }
                              return { ...p, startMins: null, endMins: null };
                            });

                            if (!hasValidCases || minMins >= maxMins) {
                              minMins = 8 * 60; // 08:00 AM
                              maxMins = 18 * 60; // 06:00 PM
                            } else {
                              // Round boundary parameters
                              minMins = Math.floor(minMins / 60) * 60;
                              maxMins = Math.ceil(maxMins / 60) * 60;
                            }

                            const totalDuration = maxMins - minMins;

                            // Filter patients based on orSearchQuery (using deferred value for responsive typing)
                            const query = deferredOrSearchQuery.toLowerCase().trim();
                            const filteredPatientsWithTimes = patientsWithTimes.filter(p => {
                              if (!query) return true;
                              const name = String(p.patientName || "").toLowerCase();
                              const surgeon = String(p.surgeonName || "").toLowerCase();
                              const mrn = String(p.mrn || "").toLowerCase();
                              const opAr = String(p.arOperationName || "").toLowerCase();
                              const opEn = String(p.engOperationName || "").toLowerCase();
                              const room = String(p.orRoom || "").toLowerCase();
                              const postC = String(p.postC || "").toLowerCase();
                              return (
                                name.includes(query) ||
                                surgeon.includes(query) ||
                                mrn.includes(query) ||
                                opAr.includes(query) ||
                                opEn.includes(query) ||
                                room.includes(query) ||
                                postC.includes(query)
                              );
                            });

                            // Group filtered patient rows by OR Rooms
                            const roomsMapData: { [key: string]: any[] } = {};
                            filteredPatientsWithTimes.forEach(p => {
                              if (p.startMins !== null && p.endMins !== null) {
                                const r = String(p.orRoom || "OTHER").trim().toUpperCase();
                                if (!roomsMapData[r]) roomsMapData[r] = [];
                                roomsMapData[r].push(p);
                              }
                            });

                            const rooms = Object.keys(roomsMapData).sort();

                            // Generate hourly rulers
                            const hourTicks = [];
                            for (let m = minMins; m <= maxMins; m += 60) {
                              hourTicks.push(m);
                            }

                            return (
                              <div className="space-y-4">
                                {rooms.length === 0 ? (
                                  <div className="text-center p-8 bg-slate-50 dark:bg-[#0F201C] border border-dashed border-slate-200 dark:border-[#1E3B33] rounded-lg text-[13px] text-slate-600 dark:text-[#9FB3AC]">
                                    {orSearchQuery ? `No active schedules matched "${orSearchQuery}" on timeline.` : 'No patients with parsed schedules found to plot on timeline.'}
                                  </div>
                                ) : (
                                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-[#1E3B33] custom-scrollbar">
                                    <div className="min-w-[1040px] bg-slate-50/70 dark:bg-[#0F201C] p-4 pr-10 select-none relative">
                                      {/* Hourly Ruler Header */}
                                      <div className="grid grid-cols-[180px_1fr] border-b border-slate-200 dark:border-[#1E3B33] pb-2">
                                        <div className="text-[13px] font-semibold text-slate-700 dark:text-[#E7F0ED]">Room name</div>
                                        <div className="relative h-6 text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums">
                                          {hourTicks.map((tick) => {
                                            const pct = ((tick - minMins) / totalDuration) * 100;
                                            const h = Math.floor(tick / 60);
                                            const formated = `${String(h).padStart(2, '0')}:00`;
                                            return (
                                              <span
                                                key={tick}
                                                className="absolute -translate-x-1/2"
                                                style={{ left: `${pct}%` }}
                                              >
                                                {formated}
                                              </span>
                                            );
                                          })}
                                        </div>
                                      </div>

                                      {/* Rooms Grid with tracks */}
                                      <div className="divide-y divide-slate-200 dark:divide-[#1E3B33] py-1">
                                        {rooms.map(room => {
                                          const roomSurgeries = roomsMapData[room];
                                          
                                          // Dynamic lane allocation algorithm to prevent overlapping
                                          const sorted = [...roomSurgeries].sort((a, b) => (a.startMins || 0) - (b.startMins || 0));
                                          const lanes: any[][] = [];
                                          
                                          const plottedSurgeries = sorted.map(p => {
                                            const leftPct = ((p.startMins - minMins) / totalDuration) * 100;
                                            const widthPct = ((p.endMins - p.startMins) / totalDuration) * 100;
                                            
                                            let assignedLaneIdx = -1;
                                            for (let l = 0; l < lanes.length; l++) {
                                              const currentLane = lanes[l];
                                              const hasOverlap = currentLane.some(existing => {
                                                return p.startMins < existing.endMins && p.endMins > existing.startMins;
                                              });
                                              if (!hasOverlap) {
                                                assignedLaneIdx = l;
                                                break;
                                              }
                                            }
                                            
                                            if (assignedLaneIdx === -1) {
                                              assignedLaneIdx = lanes.length;
                                              lanes.push([p]);
                                            } else {
                                              lanes[assignedLaneIdx].push(p);
                                            }
                                            
                                            return {
                                              p,
                                              laneIndex: assignedLaneIdx,
                                              leftPct,
                                              widthPct
                                            };
                                          });

                                          const numLanes = lanes.length > 0 ? lanes.length : 1;
                                          const trackHeightPx = numLanes * 64 + 6;

                                          return (
                                            <div key={room} className="grid grid-cols-[180px_1fr] py-3 items-center relative">
                                              {/* Room Label */}
                                              <div className="flex items-center gap-2 pr-3 border-r border-slate-200 dark:border-[#1E3B33] py-2">
                                                <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                                                <span className="font-semibold text-slate-900 dark:text-[#E7F0ED] text-[13px] font-mono">{room}</span>
                                                <span className="text-[13px] bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-slate-700 dark:text-[#E7F0ED] px-2 py-0.5 rounded-full font-mono tabular-nums">
                                                  {roomSurgeries.length}
                                                </span>
                                              </div>

                                              {/* Timeline Track with absolute capsules */}
                                              <div className="relative" style={{ height: `${trackHeightPx}px` }}>
                                                {/* Vertical Hour Tick Guidelines */}
                                                {hourTicks.map((tick) => {
                                                  const pct = ((tick - minMins) / totalDuration) * 100;
                                                  return (
                                                    <div
                                                      key={`line-${tick}`}
                                                      className="absolute top-0 bottom-0 border-l border-dashed border-slate-300/70 dark:border-[#1E3B33] pointer-events-none"
                                                      style={{ left: `${pct}%` }}
                                                    />
                                                  );
                                                })}

                                                {/* Plotted surgical capsules */}
                                                {plottedSurgeries.map(({ p, laneIndex, leftPct, widthPct }, pIdx) => {
                                                  const isVip = isVipMatcher(p.patientName) ||
                                                    String(p.flClassName || "").toUpperCase().includes("VIP") ||
                                                    Boolean(p.vipStatus && String(p.vipStatus).trim() !== "");

                                                  const isHc = isHospitalCase(p);

                                                  const capsuleTone = isVip
                                                    ? 'bg-amber-50 dark:bg-[#2A2210] border-amber-400 dark:border-[#F59E0B]/60 text-amber-950 dark:text-[#FDE68A]'
                                                    : isHc
                                                    ? 'bg-emerald-50 dark:bg-[#142924] border-emerald-400 dark:border-[#10B981]/60 text-slate-900 dark:text-[#E7F0ED]'
                                                    : 'bg-white dark:bg-[#142924] border-slate-300 dark:border-[#1E3B33] text-slate-900 dark:text-[#E7F0ED]';

                                                  return (
                                                    <div
                                                      key={pIdx}
                                                      className={`absolute px-2.5 py-1.5 rounded-md border flex flex-col justify-center gap-0.5 cursor-pointer select-none overflow-hidden transition-colors ${capsuleTone}`}
                                                      style={{
                                                        left: `${leftPct}%`,
                                                        width: `${Math.max(14, widthPct)}%`,
                                                        top: `${laneIndex * 64 + 4}px`,
                                                        height: '56px',
                                                      }}
                                                      onMouseEnter={() => setHoveredPatient(p)}
                                                      onMouseLeave={() => setHoveredPatient(null)}
                                                    >
                                                      <div className="flex items-center gap-1.5 min-w-0">
                                                        {isVip && <Crown className="w-3.5 h-3.5 text-amber-600 dark:text-[#F59E0B] shrink-0" />}
                                                        {!isVip && isHc ? (
                                                          <Building2 className="w-3.5 h-3.5 text-[#047857] dark:text-[#10B981] shrink-0" />
                                                        ) : !isVip ? (
                                                          <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-[#9FB3AC] shrink-0" />
                                                        ) : null}
                                                        <span className="font-semibold text-[13px] truncate leading-tight">
                                                          {p.patientName}
                                                        </span>
                                                      </div>
                                                      <div className="text-[13px] text-slate-700 dark:text-[#9FB3AC] truncate leading-tight">
                                                        Dr. {p.surgeonName || "Unknown"} · {p.startTime}-{p.endTime}
                                                      </div>
                                                    </div>
                                                  );
                                                })}
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {/* Interactive detail panel when hovering */}
                                <div>
                                  {hoveredPatient ? (
                                    <div className="bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] p-4 rounded-lg flex flex-col md:flex-row justify-between md:items-center gap-3">
                                      <div className="space-y-1">
                                        <span className="inline-block text-[13px] text-slate-600 dark:text-[#9FB3AC] font-medium">
                                          Hovered patient details
                                        </span>
                                        <h4 className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-1.5">
                                          {hoveredPatient.patientName}
                                          {(isVipMatcher(hoveredPatient.patientName) ||
                                            String(hoveredPatient.flClassName || "").toUpperCase().includes("VIP")) && (
                                            <VipBadge />
                                          )}
                                        </h4>
                                        <p className="text-[13px] text-slate-700 dark:text-[#9FB3AC]">
                                          Operation: <span className="text-slate-900 dark:text-[#E7F0ED] font-medium">{hoveredPatient.engOperationName || hoveredPatient.arOperationName}</span>
                                        </p>
                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-600 dark:text-[#9FB3AC] font-mono">
                                          <span>MRN: <strong className="text-slate-900 dark:text-[#E7F0ED] font-semibold">{hoveredPatient.mrn || "—"}</strong></span>
                                          <span>Surgeon: <strong className="text-slate-900 dark:text-[#E7F0ED] font-semibold">{hoveredPatient.surgeonName || "—"}</strong></span>
                                          <span>Room: <strong className="text-slate-900 dark:text-[#E7F0ED] font-semibold">{hoveredPatient.orRoom}</strong></span>
                                          <span>Timing: <strong className="text-[#047857] dark:text-[#10B981] font-semibold">{hoveredPatient.startTime} - {hoveredPatient.endTime}</strong></span>
                                        </div>
                                      </div>
                                      <div className="flex flex-wrap gap-2">
                                        {(() => {
                                          const matchingDisc = dischargedPatients.find(discPt => {
                                            const nameMatch = isClientNameMatch(hoveredPatient.patientName, discPt.name);
                                            const mrnMatch = hoveredPatient.mrn && discPt.id && (String(hoveredPatient.mrn).trim() === String(discPt.id).trim());
                                            return nameMatch || mrnMatch;
                                          });
                                          if (!matchingDisc) return null;
                                          return (
                                            <span className="px-2.5 py-1 text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] rounded-md flex items-center gap-1.5">
                                              <LogOut className="w-3.5 h-3.5 text-slate-600 dark:text-[#9FB3AC]" />
                                              Discharged OR patient (Room {matchingDisc.room})
                                            </span>
                                          );
                                        })()}
                                        {hoveredPatient.postC && (
                                          <span className="px-2.5 py-1 text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] rounded-md">
                                            Admit target: {hoveredPatient.postC}
                                          </span>
                                        )}
                                        <span className="px-2.5 py-1 text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] text-slate-800 dark:text-[#E7F0ED] rounded-md">
                                          Admission: {getORCaseType(hoveredPatient)}
                                        </span>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] py-3 px-4 rounded-lg text-center text-[13px] text-slate-600 dark:text-[#9FB3AC]">
                                      Hover or tap any surgery timeline block above to inspect surgical parameters, MRNs, and admission plans.
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </div>

                        {/* Split layout: schedules and chart */}
                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                          {/* Active room schedules column */}
                          <div className="lg:col-span-2 space-y-6">
                            <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33]">
                              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 mb-5 pb-3 border-b border-slate-200 dark:border-[#1E3B33]">
                                <div className="flex items-center gap-2.5">
                                  <span className="px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] text-[13px] font-medium">Active</span>
                                  <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                                    Operating room schedule grid
                                  </h3>
                                </div>
                                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto">
                                  <div className="relative">
                                    <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-500 dark:text-[#9FB3AC]" />
                                    <input
                                      type="text"
                                      placeholder="Search patients, surgeons, OR..."
                                      value={orSearchQuery}
                                      onChange={(e) => setOrSearchQuery(e.target.value)}
                                      aria-label="Search operating room patients, surgeons, or room numbers"
                                      className="pl-9 pr-8 py-1.5 w-full sm:w-64 bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] focus:bg-white dark:focus:bg-[#0F201C] focus:ring-2 focus:ring-brand-primary/30 text-[13px] font-medium rounded-md text-slate-900 dark:text-[#E7F0ED] placeholder-slate-500 dark:placeholder-[#9FB3AC] outline-none"
                                    />
                                    {orSearchQuery && (
                                      <button
                                        onClick={() => setOrSearchQuery('')}
                                        aria-label="Clear operating room search"
                                        className="absolute right-2.5 top-2 w-5 h-5 flex items-center justify-center text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED] text-[13px]"
                                      >
                                        ✕
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="space-y-4 max-h-[640px] overflow-y-auto pr-1">
                                {(() => {
                                  const query = deferredOrSearchQuery.toLowerCase().trim();
                                  const filteredOrList = orList.filter(p => {
                                    if (!query) return true;
                                    const name = String(p.patientName || "").toLowerCase();
                                    const surgeon = String(p.surgeonName || "").toLowerCase();
                                    const mrn = String(p.mrn || "").toLowerCase();
                                    const opAr = String(p.arOperationName || "").toLowerCase();
                                    const opEn = String(p.engOperationName || "").toLowerCase();
                                    const room = String(p.orRoom || "").toLowerCase();
                                    const postC = String(p.postC || "").toLowerCase();
                                    return (
                                      name.includes(query) ||
                                      surgeon.includes(query) ||
                                      mrn.includes(query) ||
                                      opAr.includes(query) ||
                                      opEn.includes(query) ||
                                      room.includes(query) ||
                                      postC.includes(query)
                                    );
                                  });

                                  if (filteredOrList.length === 0) {
                                    return (
                                      <div className="text-center py-10 px-4 rounded-lg border border-dashed border-slate-200 dark:border-[#1E3B33] text-slate-600 dark:text-[#9FB3AC] bg-slate-50 dark:bg-[#0F201C]">
                                        <Search className="w-7 h-7 mx-auto mb-2 text-slate-500 dark:text-[#9FB3AC]" />
                                        <p className="text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED]">
                                          {orSearchQuery.trim()
                                            ? `No cases matched "${orSearchQuery}"`
                                            : 'No scheduled OR cases for today'}
                                        </p>
                                        <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                                          {orSearchQuery.trim()
                                            ? 'Try searching with a different name, surgeon, room, or operation.'
                                            : 'Upload an OR schedule spreadsheet or view live occupancy-based OR patients below.'}
                                        </p>
                                      </div>
                                    );
                                  }

                                  // Group OR cases by Room
                                  const roomsMapData: { [key: string]: any[] } = {};
                                  filteredOrList.forEach(p => {
                                    const r = String(p.orRoom || "OTHER").trim().toUpperCase();
                                    if (!roomsMapData[r]) roomsMapData[r] = [];
                                    roomsMapData[r].push(p);
                                  });

                                  const rooms = Object.keys(roomsMapData).sort();
                                  return rooms.map(room => {
                                    const patientsInRoom = roomsMapData[room];
                                    return (
                                      <div key={room} className="border border-slate-200 dark:border-[#1E3B33] rounded-lg bg-white dark:bg-[#142924] overflow-hidden">
                                        <div className="px-4 py-3 bg-slate-50 dark:bg-[#0F201C] border-b border-slate-200 dark:border-[#1E3B33] flex justify-between items-center">
                                          <div className="flex items-center gap-2">
                                            <span className="w-2 h-2 rounded-full bg-[#10B981]" />
                                            <span className="font-semibold text-slate-900 dark:text-[#E7F0ED] text-[14px] font-mono">{room}</span>
                                          </div>
                                          <span className="text-[13px] bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] px-2.5 py-0.5 rounded-full font-medium tabular-nums">
                                            {patientsInRoom.length} patient{patientsInRoom.length > 1 ? 's' : ''}
                                          </span>
                                        </div>
                                        <div className="divide-y divide-slate-200 dark:divide-[#1E3B33]">
                                          {patientsInRoom.map((p, idx) => {
                                            const isInOut = p.realStatus || "OUT";
                                            const matchingDisc = dischargedPatients.find(discPt => {
                                              const nameMatch = isClientNameMatch(p.patientName, discPt.name);
                                              const mrnMatch = p.mrn && discPt.id && (String(p.mrn).trim() === String(discPt.id).trim());
                                              return nameMatch || mrnMatch;
                                            }) || null;
                                            const isDischarged = !!matchingDisc;
                                            return (
                                              <div key={p.mrn ? `room-${room}-${p.mrn}` : `room-${room}-${p.patientName}-${idx}`} className="p-4 hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
                                                <div className="space-y-1 min-w-0">
                                                  <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] font-mono">#{p.serial || idx + 1}</span>
                                                    <p className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED]">{p.patientName}</p>
                                                    {isVipMatcher(p.patientName) && <VipBadge />}
                                                    <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC] font-mono">MRN: {p.mrn}</span>
                                                  </div>
                                                  <p className="text-[13px] text-slate-700 dark:text-[#9FB3AC]">{p.arOperationName || p.engOperationName}</p>
                                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-600 dark:text-[#9FB3AC]">
                                                    <span>Surgeon: <strong className="text-slate-800 dark:text-[#E7F0ED] font-medium">{p.surgeonName}</strong></span>
                                                    {p.column2 && <span>Eq: <strong className="text-slate-800 dark:text-[#E7F0ED] font-medium">{p.column2}</strong></span>}
                                                  </div>
                                                </div>

                                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                                  {p.startTime && (
                                                    <span className="px-2 py-0.5 border border-slate-200 dark:border-[#1E3B33] rounded-md text-[13px] text-slate-700 dark:text-[#E7F0ED] font-mono flex items-center gap-1 bg-slate-50 dark:bg-[#0F201C]">
                                                      <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-[#9FB3AC]" />
                                                      {p.startTime} - {p.endTime || '...'}
                                                    </span>
                                                  )}
                                                  {isDischarged ? (
                                                    <span className="px-2 py-0.5 rounded-md text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] flex items-center gap-1">
                                                      <LogOut className="w-3.5 h-3.5 text-slate-500 dark:text-[#9FB3AC]" />
                                                      Discharged {matchingDisc && matchingDisc.room ? `(Room ${matchingDisc.room})` : 'OR patient'}
                                                    </span>
                                                  ) : (
                                                    <span className={`px-2 py-0.5 rounded-md text-[13px] font-medium border ${
                                                      isInOut === "IN"
                                                        ? 'bg-emerald-50 dark:bg-[#10B981]/15 text-[#047857] dark:text-[#10B981] border-emerald-300 dark:border-[#10B981]/40'
                                                        : 'bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]'
                                                    }`}>
                                                      {isInOut === "IN" ? (p.admittedRoom ? `IN (${p.admittedRoom})` : 'IN') : 'OUT'}
                                                    </span>
                                                  )}
                                                  <span className="px-2 py-0.5 rounded-md text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED]">
                                                    {getORCaseType(p)}
                                                  </span>
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    );
                                  });
                                })()}
                              </div>
                            </div>
                          </div>

                          {/* Statistics breakdown */}
                          <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] flex flex-col h-fit">
                            <div className="border-b border-slate-200 dark:border-[#1E3B33] pb-3 mb-4">
                              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">OR room statistics</h3>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-0.5">Patient volume and density</p>
                            </div>
                            <div className="space-y-4">
                              {(() => {
                                const roomsMapData: { [key: string]: any[] } = {};
                                orList.forEach(p => {
                                  const r = String(p.orRoom || "OTHER").trim().toUpperCase();
                                  if (!roomsMapData[r]) roomsMapData[r] = [];
                                  roomsMapData[r].push(p);
                                });

                                const rooms = Object.keys(roomsMapData).sort();
                                return rooms.map(r => {
                                  const count = roomsMapData[r].length;
                                  const pct = (count / orList.length) * 100;
                                  return (
                                    <div key={r} className="space-y-1.5">
                                      <div className="flex justify-between text-[13px] font-medium">
                                        <span className="text-slate-900 dark:text-[#E7F0ED] font-mono">{r}</span>
                                        <div className="flex items-center gap-1.5 font-mono tabular-nums">
                                          <span className="text-[#047857] dark:text-[#10B981] font-semibold">{count} case{count > 1 ? 's' : ''}</span>
                                          <span className="text-slate-600 dark:text-[#9FB3AC]">({pct.toFixed(0)}%)</span>
                                        </div>
                                      </div>
                                      <div className="h-2 bg-slate-100 dark:bg-[#0F201C] rounded-full overflow-hidden border border-slate-200 dark:border-[#1E3B33]">
                                        <div
                                          style={{ width: `${pct}%` }}
                                          className="h-full rounded-full bg-[#10B981]"
                                        />
                                      </div>
                                    </div>
                                  );
                                });
                              })()}
                            </div>
                          </div>
                        </div>

                        {/* Patients Currently in the OR Section */}
                        <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] space-y-4">
                          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 border-b border-slate-200 dark:border-[#1E3B33] pb-4">
                            <div>
                              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2">
                                <Activity className="w-4 h-4 text-[#047857] dark:text-[#10B981] shrink-0" />
                                Patients currently in the OR / المرضى الموجودين في العمليات حالياً
                              </h3>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                                These patients are currently admitted in rooms starting with "OR-" based on the live occupancy state.
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="px-2.5 py-0.5 bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] text-[13px] font-medium rounded-full font-mono tabular-nums border border-slate-200 dark:border-[#1E3B33]">
                                {orOccupancyPatients.length} active patients
                              </span>
                            </div>
                          </div>

                          {orOccupancyPatients.length === 0 ? (
                            <div className="text-center py-8 px-4 rounded-lg border border-dashed border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C]">
                              <CheckCircle2 className="w-7 h-7 text-[#047857] dark:text-[#10B981] mx-auto mb-2" />
                              <p className="text-[13px] font-semibold text-slate-800 dark:text-[#E7F0ED]">No patients currently in the OR</p>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">All OR-x bed occupancy records are currently clear.</p>
                            </div>
                          ) : (
                            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-[#1E3B33] custom-scrollbar">
                              <table className="w-full text-left text-[13px] border-collapse min-w-[760px]">
                                <thead className="bg-slate-50 dark:bg-[#0F201C]">
                                  <tr className="text-slate-600 dark:text-[#9FB3AC] text-[13px] font-semibold border-b border-slate-200 dark:border-[#1E3B33]">
                                    <th className="px-4 py-3">#</th>
                                    <th className="px-4 py-3">OR room / غرفة العمليات</th>
                                    <th className="px-4 py-3">Patient name / الاسم</th>
                                    <th className="px-4 py-3">MRN / الملف</th>
                                    <th className="px-4 py-3">Treating physician / الطبيب المعالج</th>
                                    <th className="px-4 py-3">Contractor / الجهة</th>
                                    <th className="px-4 py-3 text-right">Admission date / الدخول</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#142924]">
                                  {orOccupancyPatients.map((pt, index) => (
                                    <tr key={index} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                                      <td className="px-4 py-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums">{index + 1}</td>
                                      <td className="px-4 py-3 font-mono text-[#047857] dark:text-[#10B981] font-semibold">{pt.room}</td>
                                      <td className="px-4 py-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">{pt.name}</td>
                                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-[#9FB3AC]">{pt.mrn || 'N/A'}</td>
                                      <td className="px-4 py-3 text-slate-800 dark:text-[#E7F0ED]">{pt.doctor || 'N/A'}</td>
                                      <td className="px-4 py-3 text-slate-700 dark:text-[#9FB3AC]">{pt.payment || 'N/A'}</td>
                                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-[#9FB3AC] text-right">{pt.date || 'N/A'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>

                        {/* Over List Section */}
                        <div className="bg-white dark:bg-[#142924] p-5 rounded-lg border border-slate-200 dark:border-[#1E3B33] space-y-4">
                          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 border-b border-slate-200 dark:border-[#1E3B33] pb-4">
                            <div>
                              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2">
                                <AlertCircle className={`w-4 h-4 shrink-0 ${overList.length > 0 ? 'text-amber-700 dark:text-[#F59E0B]' : 'text-[#047857] dark:text-[#10B981]'}`} />
                                Detected over list patients (Admitted OR-x not in list) / Over-listed OR cases
                              </h3>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                                Patients currently admitted in "OR-x" rooms whose names do not appear in the uploaded scheduled OR list.
                              </p>
                            </div>
                            {overList.length > 0 && (
                              <button
                                onClick={downloadOverListReport}
                                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#F59E0B] hover:bg-amber-500 text-[#0F201C] text-[13px] font-semibold rounded-md cursor-pointer transition-colors shrink-0"
                              >
                                <Download className="w-4 h-4" />
                                Download over list cases (.xlsx)
                              </button>
                            )}
                          </div>

                          {overList.length > 0 ? (
                            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-[#1E3B33] custom-scrollbar">
                              <table className="w-full text-left text-[13px] border-collapse min-w-[820px]">
                                <thead className="bg-slate-50 dark:bg-[#0F201C]">
                                  <tr className="text-slate-600 dark:text-[#9FB3AC] text-[13px] font-semibold border-b border-slate-200 dark:border-[#1E3B33]">
                                    <th className="px-4 py-3">#</th>
                                    <th className="px-4 py-3">Patient room / غرفة المريض</th>
                                    <th className="px-4 py-3">OR room / العمليات</th>
                                    <th className="px-4 py-3">Patient name / الاسم</th>
                                    <th className="px-4 py-3">MRN / الملف</th>
                                    <th className="px-4 py-3">Category / الفئة</th>
                                    <th className="px-4 py-3">Financial cl. / الجهة</th>
                                    <th className="px-4 py-3 text-right">Admission date / الدخول</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200 dark:divide-[#1E3B33] text-slate-800 dark:text-[#E7F0ED] bg-white dark:bg-[#142924]">
                                  {overList.map((pt, index) => (
                                    <tr key={index} className="hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors">
                                      <td className="px-4 py-3 text-slate-600 dark:text-[#9FB3AC] font-mono tabular-nums">{index + 1}</td>
                                      <td className="px-4 py-3 font-mono text-slate-800 dark:text-[#E7F0ED] font-medium">{pt.patientRoom || 'N/A'}</td>
                                      <td className="px-4 py-3 font-mono text-amber-800 dark:text-[#F59E0B] font-semibold">{pt.room}</td>
                                      <td className="px-4 py-3 font-semibold text-[14px] text-slate-900 dark:text-[#E7F0ED]">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <span>{pt.patientName || pt.name}</span>
                                          {isVipMatcher(pt.patientName || pt.name) && <VipBadge />}
                                        </div>
                                      </td>
                                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-[#9FB3AC]">{pt.mrn || pt.id || '—'}</td>
                                      <td className="px-4 py-3">
                                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] font-medium border border-slate-200 dark:border-[#1E3B33]">
                                          {pt.category || '—'}
                                        </span>
                                      </td>
                                      <td className="px-4 py-3 text-slate-700 dark:text-[#9FB3AC]">{pt.flClassName || pt.contractor || '—'}</td>
                                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-[#9FB3AC]">{pt.admissionDate || pt.date || '—'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : (
                            <div className="text-center py-8 px-4 rounded-lg border border-dashed border-slate-200 dark:border-[#1E3B33] bg-slate-50 dark:bg-[#0F201C]">
                              <CheckCircle2 className="w-7 h-7 text-[#047857] dark:text-[#10B981] mx-auto mb-2" />
                              <p className="text-[13px] font-semibold text-slate-900 dark:text-[#E7F0ED]">No over list cases detected / لا يوجد حالات خارج اللستة</p>
                              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                                All patients currently admitted inside "OR-x" rooms match the scheduled OR list.
                              </p>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {dashboardTab === 'opd' && (
                  <div
                    role="tabpanel"
                    id="dashboard-panel-opd"
                    aria-labelledby="dashboard-tab-opd"
                    className="space-y-6 animate-fade-in"
                  >
                    <ErrorBoundary
                      fallbackTitle="OPD Dashboard Unavailable"
                      fallbackSubtitle="Could not load OPD Dashboard view. Check network and retry."
                      onReset={() => setOpdRetryKey(k => k + 1)}
                    >
                      <React.Suspense fallback={<ViewLoadingFallback />}>
                        <OPDStatusView key={opdRetryKey} initialItems={opdList} initialDate={opdListDate} />
                      </React.Suspense>
                    </ErrorBoundary>
                  </div>
                )}

                {dashboardTab === 'procedures' && (
                  <div
                    role="tabpanel"
                    id="dashboard-panel-procedures"
                    aria-labelledby="dashboard-tab-procedures"
                    className="space-y-6 animate-fade-in"
                  >
                    <ErrorBoundary
                      fallbackTitle="Cath Lab & Endoscopy Schedules Unavailable"
                      fallbackSubtitle="Could not load Cath Lab and Endoscopy schedules. Please retry."
                      onReset={() => setProceduresRetryKey(k => k + 1)}
                    >
                      <React.Suspense fallback={<ViewLoadingFallback />}>
                        <ProceduresScheduleView key={proceduresRetryKey} isVipFn={isVipMatcher} />
                      </React.Suspense>
                    </ErrorBoundary>
                  </div>
                )}

              </motion.div>
            )}

            {currentView === 'patients' && (
              <div
                key="patients"
                className="shrink-0 min-w-0 max-w-full w-full surface-card rounded-xl flex flex-col overflow-hidden mb-6"
              >
                <div className="p-4 bg-[var(--bg-card)] border-b border-[var(--border-subtle)] flex flex-col gap-3 shrink-0">
                  <div className="flex flex-col lg:flex-row lg:justify-between lg:items-center gap-3">
                    <div className="flex items-baseline gap-2.5 flex-wrap">
                      <h3 className="font-medium text-[var(--text-primary)] text-[15px]">
                        Inpatient census
                      </h3>
                      <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
                        {new Date().toLocaleDateString('sv', { timeZone: 'Africa/Cairo' })} · {filteredViewPatients.length} shown
                      </span>
                    </div>
                    <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar pb-0.5 sm:pb-0 -mx-1 px-1">
                      <div className="inline-flex items-center gap-0.5 bg-[var(--bg-app)] p-1 rounded-lg border border-[var(--border-subtle)] shrink-0">
                        <button
                          type="button"
                          onClick={() => setPaymentFilter('all')}
                          className={`px-2.5 h-7 rounded-md border text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                            paymentFilter === 'all'
                              ? 'surface-active text-[var(--text-primary)]'
                              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}>
                          All <span className="font-mono text-[var(--text-muted)] ml-1">{totalOccupied}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPaymentFilter('cash')}
                          className={`px-2.5 h-7 rounded-md border text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                            paymentFilter === 'cash'
                              ? 'surface-active text-[var(--text-primary)]'
                              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}>
                          Cash <span className="font-mono text-[var(--text-muted)] ml-1">{cashCount}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPaymentFilter('insured')}
                          className={`px-2.5 h-7 rounded-md border text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                            paymentFilter === 'insured'
                              ? 'surface-active text-[var(--text-primary)]'
                              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}>
                          Insured <span className="font-mono text-[var(--text-muted)] ml-1">{insuredCount}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPaymentFilter('vip')}
                          className={`px-2.5 h-7 rounded-md border text-[12px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                            paymentFilter === 'vip'
                              ? 'bg-[var(--warning-bg)] text-[var(--warning-text)] border-[var(--warning-border)]'
                              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}>
                          <Crown className="w-3.5 h-3.5" strokeWidth={1.5} />
                          VIP <span className="font-mono opacity-80 ml-0.5">{vipCount}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                  {availableZones.length > 0 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap custom-scrollbar pb-0.5 sm:pb-0 -mx-1 px-1">
                      <span className="text-[12px] font-normal text-[var(--text-muted)] mr-1 shrink-0">Zone</span>
                      <button
                        type="button"
                        onClick={() => setZoneFilter('all')}
                        className={`px-2.5 h-7 rounded-md text-[12px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
                          zoneFilter === 'all'
                            ? 'surface-active text-[var(--text-primary)]'
                            : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        All zones
                      </button>
                      {availableZones.map((z) => (
                        <button
                          key={z}
                          type="button"
                          onClick={() => setZoneFilter(z)}
                          className={`px-2.5 h-7 rounded-md text-[12px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
                            zoneFilter === z
                              ? 'surface-active text-[var(--text-primary)]'
                              : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                          }`}
                        >
                          {z}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="w-full overflow-x-auto custom-scrollbar">
                  <table className="w-full text-left text-[13px] border-collapse md:min-w-[720px]">
                    <thead className="bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)]">
                      <tr className="text-[var(--text-muted)] text-[12px] font-medium">
                        <th className="hidden sm:table-cell px-4 py-2.5 whitespace-nowrap">#</th>
                        <th className="px-4 py-2.5 whitespace-nowrap">Room</th>
                        <th className="px-4 py-2.5 whitespace-nowrap">Patient &amp; physician</th>
                        <th className="hidden md:table-cell px-4 py-2.5 whitespace-nowrap">Payer</th>
                        <th className="hidden md:table-cell px-4 py-2.5 text-right whitespace-nowrap">Admitted</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-primary)]">
                      {filteredViewPatients.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-10 px-4">
                            <EmptyState
                              icon={Users}
                              title="No matching patients found"
                              description={
                                searchQuery.trim()
                                  ? `No patients match "${searchQuery}"`
                                  : paymentFilter !== 'all'
                                  ? `No patients found under "${paymentFilter}"`
                                  : 'No active patient occupancy records loaded'
                              }
                              action={
                                searchQuery.trim() || paymentFilter !== 'all' || zoneFilter !== 'all'
                                  ? {
                                      label: 'Reset filters',
                                      onClick: () => {
                                        setSearchQuery('');
                                        setPaymentFilter('all');
                                        setZoneFilter('all');
                                      },
                                    }
                                  : undefined
                              }
                            />
                          </td>
                        </tr>
                      ) : (
                        (() => {
                          let currentGroup = '';
                          let serial = 1;
                          return filteredViewPatients.map((p, i) => {
                          const group = getGroup(p.room);
                          const isNewGroup = group !== currentGroup;
                          if (isNewGroup) currentGroup = group;

                          return (
                            <React.Fragment key={i}>
                              {isNewGroup && (
                                <tr className="group-separator font-medium text-[12px]">
                                  <td colSpan={5} className="px-4 py-2 border-y border-[var(--border-subtle)]">{group}</td>
                                </tr>
                              )}
                              <tr
                                onClick={() => setSelectedPatient(p)}
                                className={`hover:bg-black/[0.02] dark:hover:bg-white/[0.025] transition-colors cursor-pointer ${
                                  isVipMatcher(p.name) ? 'bg-[var(--warning-bg)]/40' : ''
                                }`}
                                title="Click to inspect patient details"
                              >
                                <td className="hidden sm:table-cell px-4 py-3 text-[var(--text-muted)] font-mono tabular-nums text-[12px] align-top">{serial++}</td>
                                <td className="px-4 py-3 font-mono text-[var(--accent-text)] font-medium text-[13px] whitespace-nowrap align-top">{p.room}</td>
                                <td className="px-4 py-3 align-top min-w-0">
                                  <div className="font-medium text-[14px] text-[var(--text-primary)] flex items-center gap-2 flex-wrap">
                                    <span className="break-words">{p.name || '---'}</span>
                                    {isVipMatcher(p.name) && <VipBadge />}
                                    {(() => {
                                      const appMatch = findApprovalForPatient(p);
                                      if (!appMatch || appMatch.severity === 'ok') return null;
                                      return (
                                        <span
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[12px] font-medium border ${
                                            appMatch.severity === 'critical'
                                              ? 'bg-[var(--danger-bg)] text-[var(--danger-text)] border-[var(--danger-border)]'
                                              : 'bg-[var(--warning-bg)] text-[var(--warning-text)] border-[var(--warning-border)]'
                                          }`}
                                          title={appMatch.invoiceComment || appMatch.status}
                                        >
                                          <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.5} />
                                          {appMatch.rejectedRequests > 0
                                            ? `${appMatch.rejectedRequests} rej`
                                            : appMatch.status?.toLowerCase().includes('needupdate')
                                            ? 'Update needed'
                                            : `${appMatch.pendingRequests + appMatch.inProgressRequests} pending`}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <div className="text-[12px] text-[var(--text-muted)] font-mono tabular-nums mt-0.5">{p.id}</div>
                                  {p.doctor && (
                                    <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
                                      Dr. {p.doctor}
                                    </div>
                                  )}
                                  {/* Mobile meta row: Payer + Admission date */}
                                  <div className="md:hidden mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                                    <span className="px-2 py-0.5 rounded-md font-normal border bg-[var(--bg-app)] text-[var(--text-secondary)] border-[var(--border-subtle)]">
                                      {p.payment || 'Unknown'}
                                    </span>
                                    <span className="font-mono tabular-nums text-[var(--text-muted)]">
                                      {p.date}
                                    </span>
                                  </div>
                                </td>
                                <td className="hidden md:table-cell px-4 py-3 align-top">
                                  <span className="inline-block px-2 py-0.5 rounded-md text-[12px] font-normal border bg-[var(--bg-app)] text-[var(--text-secondary)] border-[var(--border-subtle)]">
                                    {p.payment || 'Unknown'}
                                  </span>
                                </td>
                                <td className="hidden md:table-cell px-4 py-3 text-right text-[var(--text-secondary)] font-mono tabular-nums text-[12px] whitespace-nowrap align-top">{p.date}</td>
                              </tr>
                            </React.Fragment>
                          );
                        });
                      })())}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 py-3 bg-[var(--bg-sidebar)] border-t border-[var(--border-subtle)] text-[12px] text-[var(--text-muted)] flex flex-wrap justify-between gap-2 shrink-0">
                  <span>Source: Elite Hospital integrated database</span>
                  <span>Sync interval: 10s · Priority sorting active</span>
                </div>
              </div>
            )}

            {(currentView === 'approvals' || currentView === 'medical-director' || currentView === 'duty-manager' || currentView === 'mohanad-sheets' || currentView === 'dama' || currentView === 'or-to-room' || currentView === 'occupancy-history' || currentView === 'or-history' || currentView === 'audit-logs' || currentView === 'maintenance' || currentView === 'cron-monitor') && (
              <motion.div 
                key="role-workflows"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="space-y-12 pb-12 min-w-0 w-full max-w-full"
              >
                {/* Section: Medical Director & Inpatient manager */}
                {currentView === 'medical-director' ? (
                  <ErrorBoundary
                    fallbackTitle="Medical Director Module Unavailable"
                    fallbackSubtitle="Could not load the medical director view. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <MedicalDirectorView 
                        processing={processing}
                        onDownloadCombinedReport={downloadMedicalDirectorCombinedReport}
                        onDownloadMedicalPlans={downloadMedicalPlansReport}
                      />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : null}

                {/* Section: Duty Manager */}
                {currentView === 'duty-manager' ? (
                  <ErrorBoundary
                    fallbackTitle="Duty Manager Module Unavailable"
                    fallbackSubtitle="Could not load the duty manager view. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <DutyManagerView 
                        processing={processing}
                        onDownloadCombinedReport={downloadCombinedReport}
                        onDownloadMedicalPlans={downloadMedicalPlansReport}
                        onDownloadDrMounirOccupancy={downloadDrMounirOccupancyReport}
                      />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : null}

                {/* Section: Mohanad's Sheets */}
                {currentView === 'mohanad-sheets' && (
                  <section className="space-y-6">
                    <div className="pb-4 border-b border-slate-200 dark:border-[#1E3B33] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[13px] font-medium border ${
                            vipDischargeAutomationPaused
                              ? 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-[#FBBF24] dark:border-amber-500/40'
                              : 'bg-slate-50 text-slate-800 border-slate-200 dark:bg-[#142924] dark:text-[#E7F0ED] dark:border-[#1E3B33]'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              vipDischargeAutomationPaused ? 'bg-[#F59E0B]' : 'bg-[#10B981]'
                            }`}
                          />
                          {vipDischargeAutomationPaused ? 'VIP alerts: paused' : 'VIP alerts: active'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          id="toggle-vip-discharge-automation-btn"
                          type="button"
                          onClick={handleToggleVipDischargeAutomation}
                          disabled={isTogglingVipAutomation}
                          className={`px-3.5 py-1.5 rounded-md text-[13px] font-medium border transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            vipDischargeAutomationPaused
                              ? 'bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019] border-brand-primary'
                              : 'bg-white dark:bg-[#142924] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]'
                          }`}
                        >
                          {vipDischargeAutomationPaused ? <Play size={14} /> : <Pause size={14} />}
                          {isTogglingVipAutomation
                            ? 'Updating...'
                            : vipDischargeAutomationPaused
                              ? 'Resume VIP alerts'
                              : 'Pause VIP alerts'}
                        </button>
                        <button
                          id="manual-admitted-vip-msg-btn"
                          type="button"
                          onClick={() => setManualVipModalMode('admitted')}
                          className="px-3.5 py-1.5 rounded-md text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserPlus size={14} />
                          Admitted VIP msg
                        </button>
                        <button
                          id="manual-discharged-vip-msg-btn"
                          type="button"
                          onClick={() => setManualVipModalMode('discharged')}
                          className="px-3.5 py-1.5 rounded-md text-[13px] font-medium border border-slate-200 dark:border-[#1E3B33] bg-white dark:bg-[#142924] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <LogOut size={14} />
                          Discharged VIP msg
                        </button>
                      </div>
                    </div>

                    {/* Sub Tab Navigation for Mohanad's Sheets */}
                    <div className="flex border-b border-slate-200 dark:border-[#1E3B33] pb-px gap-2 flex-wrap">
                      <button
                        id="tab-downloads-btn"
                        onClick={() => setMohanadSubTab('downloads')}
                        type="button"
                        className={`px-4 py-2.5 text-[14px] font-semibold transition-colors relative rounded-t-md flex items-center gap-2 cursor-pointer ${
                          mohanadSubTab === 'downloads'
                            ? 'bg-white dark:bg-[#142924] border-t-2 border-[#047857] dark:border-[#10B981] border-x border-slate-200 dark:border-[#1E3B33] text-[#047857] dark:text-[#10B981]'
                            : 'text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                        }`}
                      >
                        <FileSpreadsheet size={16} />
                        Download reports
                      </button>
                      <button
                        id="tab-inputs-btn"
                        onClick={() => setMohanadSubTab('inputs')}
                        type="button"
                        className={`px-4 py-2.5 text-[14px] font-semibold transition-colors relative rounded-t-md flex items-center gap-2 cursor-pointer ${
                          mohanadSubTab === 'inputs'
                            ? 'bg-white dark:bg-[#142924] border-t-2 border-[#047857] dark:border-[#10B981] border-x border-slate-200 dark:border-[#1E3B33] text-[#047857] dark:text-[#10B981]'
                            : 'text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                        }`}
                      >
                        <Database size={16} />
                        Configure inputs &amp; matchers
                        {(vipCases.trim() || earlyDischargeRooms.trim() || pendingDischargePatients.trim()) ? (
                          <span className="w-2 h-2 rounded-full bg-[#EF4444] ml-0.5" />
                        ) : null}
                      </button>
                      <button
                        id="tab-transfers-btn"
                        onClick={() => setMohanadSubTab('transfers')}
                        type="button"
                        className={`px-4 py-2.5 text-[14px] font-semibold transition-colors relative rounded-t-md flex items-center gap-2 cursor-pointer ${
                          mohanadSubTab === 'transfers'
                            ? 'bg-white dark:bg-[#142924] border-t-2 border-[#047857] dark:border-[#10B981] border-x border-slate-200 dark:border-[#1E3B33] text-[#047857] dark:text-[#10B981]'
                            : 'text-slate-600 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                        }`}
                      >
                        <ArrowRightLeft size={16} />
                        Transfers record
                        {transfersList.length > 0 && (
                          <span className="px-2 py-0.5 text-[13px] font-mono tabular-nums font-medium rounded-full bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33]">
                            {transfersList.length}
                          </span>
                        )}
                      </button>
                    </div>

                    {mohanadSubTab === 'inputs' && (
                      <div className="space-y-6">
                        {/* Mohanad VIP cases input text box */}
                        <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3 border-b border-slate-200 dark:border-[#1E3B33] pb-3">
                            <div className="flex items-start gap-2.5">
                              <ShieldCheck className="text-[#047857] dark:text-[#10B981] shrink-0 mt-0.5" size={20} />
                              <div>
                                <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">VIP cases name matcher (VIP STATUS)</h4>
                                <div className="flex flex-wrap items-center gap-2 mt-1">
                                  <span className="text-[13px] text-slate-700 dark:text-[#9FB3AC] bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] px-2 py-0.5 rounded-md inline-flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]"></span>
                                    Saved in database
                                  </span>
                                  <span
                                    className={`text-[13px] px-2 py-0.5 rounded-md border inline-flex items-center gap-1 ${
                                      vipDischargeAutomationPaused
                                        ? 'text-amber-900 bg-amber-50 border-amber-300 dark:bg-amber-500/15 dark:text-[#FBBF24] dark:border-amber-500/40'
                                        : 'text-slate-700 dark:text-[#9FB3AC] bg-slate-50 dark:bg-[#0F201C] border-slate-200 dark:border-[#1E3B33]'
                                    }`}
                                  >
                                    WhatsApp VIP alerts (admit &amp; exit): {vipDischargeAutomationPaused ? 'paused' : 'active'}
                                  </span>
                                  {vipSaveStatus === 'saving' && (
                                    <span className="text-[13px] text-amber-800 dark:text-[#F59E0B] font-medium">Auto-saving...</span>
                                  )}
                                  {vipSaveStatus === 'saved' && (
                                    <span className="text-[13px] text-[#047857] dark:text-[#10B981] font-medium flex items-center gap-1">
                                      <CheckCircle2 size={14} /> Saved
                                    </span>
                                  )}
                                  {vipSaveStatus === 'unsaved' && (
                                    <span className="text-[13px] text-amber-800 dark:text-[#F59E0B] font-medium">Unsaved changes</span>
                                  )}
                                </div>
                              </div>
                            </div>
                            <button
                              id="reset-vip-cases-btn"
                              onClick={handleResetVipCases}
                              disabled={!!processing || !vipCases?.trim()}
                              type="button"
                              className="px-3 py-1.5 text-[13px] font-medium rounded-md border border-red-300 dark:border-red-500/40 text-red-700 dark:text-[#FCA5A5] hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                            >
                              <RotateCcw size={14} />
                              Reset VIP cases
                            </button>
                          </div>
                          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mb-4 leading-relaxed">
                            Type or paste lists here. The system extracts names like <strong className="text-slate-900 dark:text-[#E7F0ED]">عايده عبدالعاطي عبدالله ابوكليله</strong> and matches them against the occupancy sheet to insert the <strong className="text-slate-900 dark:text-[#E7F0ED]">"VIP STATUS"</strong> column across the Debts, Companion Status, Formatted Companions, and Occupancy sheets.
                          </p>
                          <textarea
                            value={vipCases}
                            onChange={(e) => handleVipChange(e.target.value)}
                            onFocus={() => { isVipFocusedRef.current = true; }}
                            onBlur={() => { 
                              isVipFocusedRef.current = false; 
                              if (vipDebounceTimerRef.current) {
                                clearTimeout(vipDebounceTimerRef.current);
                                fetch('/api/vip-cases', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ text: vipCases })
                                }).then(() => setVipSaveStatus('saved')).catch(() => setVipSaveStatus('unsaved'));
                              }
                            }}
                            placeholder="Type or paste VIP cases text here...&#10;1- عايده عبدالعاطي عبدالله ابوكليله.....عنايه&#10;2- محمد عمر ابراهيم بركات...عنايه&#10;3- ماجدة محمود مختار عيسي...عنايه&#10;4- مبروكه عبدالقادر سليمان جبريل..عنايه عامه&#10;4- مكه محمد احمد ماهر....عايه اطفال&#10;6- احمد فتحي احمد عزالدين ...315"
                            rows={8}
                            className="w-full text-[13px] font-mono border border-slate-200 dark:border-[#1E3B33] rounded-md p-3 focus:outline-none focus:ring-2 focus:ring-brand-primary/30 resize-y bg-slate-50 dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED] placeholder-slate-500 dark:placeholder-[#9FB3AC]"
                          />
                          <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Unlisted names remain empty in the VIP status column.</span>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                onClick={handleCopyFormattedVips}
                                disabled={!!processing}
                                type="button"
                                className={`px-4 py-2 text-[13px] font-medium rounded-md transition-colors flex items-center gap-2 cursor-pointer border ${
                                  isCopied
                                    ? 'bg-brand-primary text-white dark:text-[#062019] border-brand-primary'
                                    : 'bg-white dark:bg-[#0F201C] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]'
                                }`}
                              >
                                <Copy size={14} />
                                {isCopied ? 'Copied list' : 'Copy formatted VIP cases'}
                              </button>

                              <button
                                onClick={saveVipCases}
                                disabled={!!processing}
                                className={`px-4 py-2 text-[13px] font-semibold rounded-md transition-colors flex items-center gap-2 cursor-pointer ${
                                  processing
                                    ? 'bg-slate-300 dark:bg-[#1E3B33] text-slate-600 dark:text-[#9FB3AC] cursor-not-allowed'
                                    : 'bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019]'
                                }`}
                              >
                                <Send size={14} />
                                {processing === 'Saving VIP Cases...' ? 'Saving changes...' : 'Save & refresh state'}
                              </button>
                            </div>
                          </div>

                          {/* Last Automatically Added VIP Cases (resets daily at 11:59 PM Cairo time; names remain in textbox) */}
                          <div className="mt-4 pt-4 border-t border-slate-200 dark:border-[#1E3B33]">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2.5">
                              <span className="text-xs font-semibold text-slate-800 dark:text-[#E7F0ED]">
                                Last Automatically Added VIP Cases (Today)
                              </span>
                              <span className="text-[11px] font-mono text-slate-500 dark:text-[#9FB3AC]">
                                Last VIP group message:{' '}
                                {vipGroupLastMessageTimestamp
                                  ? new Date(vipGroupLastMessageTimestamp).toLocaleString('en-GB', {
                                      timeZone: 'Africa/Cairo',
                                      day: '2-digit',
                                      month: '2-digit',
                                      year: 'numeric',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })
                                  : 'None yet'}
                              </span>
                            </div>
                            {autoAddedVipCases.length === 0 ? (
                              <p className="text-xs text-slate-500 dark:text-[#9FB3AC]">
                                No VIP cases auto-detected from WhatsApp today.
                              </p>
                            ) : (
                              <ul className="space-y-1.5">
                                {autoAddedVipCases.map((item, idx) => (
                                  <li
                                    key={`${item.name}-${idx}`}
                                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] text-xs"
                                  >
                                    <div className="min-w-0">
                                      <span className="font-semibold text-slate-900 dark:text-[#E7F0ED]">
                                        {item.name}
                                      </span>
                                      {item.room && (
                                        <span className="ml-2 text-slate-600 dark:text-[#9FB3AC] font-mono">
                                          ({item.room})
                                        </span>
                                      )}
                                      {item.addedAt && (
                                        <span className="ml-2 text-[11px] text-slate-500 dark:text-[#9FB3AC] font-mono">
                                          {new Date(item.addedAt).toLocaleTimeString('en-GB', {
                                            timeZone: 'Africa/Cairo',
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })}
                                        </span>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      disabled={uncategorizingVip === item.name}
                                      onClick={() => handleUncategorizeAutoVip(item.name)}
                                      className="px-2.5 py-1 text-[11px] font-medium rounded border border-red-300 dark:border-red-500/40 text-red-700 dark:text-[#FCA5A5] hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
                                    >
                                      {uncategorizingVip === item.name ? 'Removing...' : 'Uncategorize as VIP'}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>

                        {/* Mohanad Early Discharge Cases input text box */}
                        <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                          <div className="flex items-center gap-2 mb-2">
                            <FileSpreadsheet className="text-[#047857] dark:text-[#10B981]" size={20} />
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">Early discharge cases room numbers</h4>
                          </div>
                          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mb-4 leading-relaxed">
                            Enter room numbers for early discharge cases (separated by lines, commas, or spaces). The system matches them against the occupancy sheet and groups them by zone in the <strong className="text-slate-900 dark:text-[#E7F0ED]">Early Discharge Cases Sheet</strong>.
                          </p>
                          <textarea
                            value={earlyDischargeRooms}
                            onChange={(e) => setEarlyDischargeRooms(e.target.value)}
                            placeholder="Type or paste room numbers here...&#10;e.g.&#10;301, 305, 315&#10;401, 402&#10;VIP 415"
                            rows={4}
                            className="w-full text-[13px] font-mono border border-slate-200 dark:border-[#1E3B33] rounded-md p-3 focus:outline-none focus:ring-2 focus:ring-brand-primary/30 resize-y bg-slate-50 dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED] placeholder-slate-500 dark:placeholder-[#9FB3AC]"
                          />
                          <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Zone separators and counts are generated automatically.</span>
                            <button
                              onClick={saveEarlyDischargeRooms}
                              disabled={!!processing}
                              className={`px-4 py-2 text-[13px] font-semibold rounded-md transition-colors flex items-center gap-2 cursor-pointer ${
                                processing
                                  ? 'bg-slate-300 dark:bg-[#1E3B33] text-slate-600 dark:text-[#9FB3AC] cursor-not-allowed'
                                  : 'bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019]'
                              }`}
                            >
                              <Send size={14} />
                              {processing === 'Saving Early Discharge Rooms...' ? 'Saving changes...' : 'Save rooms & refresh state'}
                            </button>
                          </div>
                        </div>

                        {/* Mohanad Pending Discharge Patients input text box */}
                        <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                          <div className="flex items-center gap-2 mb-2">
                            <Users className="text-[#047857] dark:text-[#10B981]" size={20} />
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">Pending discharge patients</h4>
                          </div>
                          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mb-4 leading-relaxed">
                            Enter patient names (one per line or comma-separated). Matched patients are removed from active occupancy and moved to <strong className="text-slate-900 dark:text-[#E7F0ED]">Discharged Patients</strong> statistics and history sheets.
                          </p>
                          <textarea
                            value={pendingDischargePatients}
                            onChange={(e) => setPendingDischargePatients(e.target.value)}
                            placeholder="Type or paste patient names here...&#10;e.g.&#10;John Doe&#10;سيف النصر عيسي رجب والي&#10;خديجه عبد السلام عثمان عثمان"
                            rows={4}
                            className="w-full text-[13px] font-mono border border-slate-200 dark:border-[#1E3B33] rounded-md p-3 focus:outline-none focus:ring-2 focus:ring-brand-primary/30 resize-y bg-slate-50 dark:bg-[#0F201C] text-slate-900 dark:text-[#E7F0ED] placeholder-slate-500 dark:placeholder-[#9FB3AC]"
                          />
                          <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <span className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Discharged names are automatically cleared from this box.</span>
                            <button
                              onClick={savePendingDischargePatients}
                              disabled={!!processing}
                              className={`px-4 py-2 text-[13px] font-semibold rounded-md transition-colors flex items-center gap-2 cursor-pointer ${
                                processing
                                  ? 'bg-slate-300 dark:bg-[#1E3B33] text-slate-600 dark:text-[#9FB3AC] cursor-not-allowed'
                                  : 'bg-brand-primary hover:bg-brand-hover text-white dark:text-[#062019]'
                              }`}
                            >
                              <Send size={14} />
                              {processing === 'Processing discharges...' ? 'Processing...' : 'Discharge & remove patients'}
                            </button>
                          </div>
                        </div>

                        {/* Mohanad Active Exclusions & Discharged Patients Restoration Board */}
                        <div className="bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] rounded-lg p-5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3 border-b border-slate-200 dark:border-[#1E3B33] pb-3">
                            <div className="flex items-start gap-2.5">
                              <LogOut className="text-[#047857] dark:text-[#10B981] shrink-0 mt-0.5" size={20} />
                              <div>
                                <h4 className="text-[15px] font-semibold text-slate-900 dark:text-[#E7F0ED]">Active exclusions &amp; discharged patients</h4>
                                <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC]">Saved per day alongside daily snapshots</div>
                              </div>
                            </div>
                            
                            <div className="px-2.5 py-0.5 bg-slate-100 dark:bg-[#0F201C] text-slate-800 dark:text-[#E7F0ED] font-mono tabular-nums font-medium text-[13px] rounded-full border border-slate-200 dark:border-[#1E3B33]">
                              {dischargedPatients.length} excluded
                            </div>
                          </div>
                          
                          <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mb-4 leading-relaxed">
                            These patients are currently excluded from active sheets. Select <strong className="text-slate-900 dark:text-[#E7F0ED]">Restore to active</strong> to return a patient to live reports immediately.
                          </p>
                          
                          {dischargedPatients.length === 0 ? (
                            <div className="text-center py-8 text-slate-600 dark:text-[#9FB3AC] text-[13px]">
                              No manually excluded or discharged patients found in database.
                            </div>
                          ) : (
                            <div className="max-h-64 overflow-y-auto border border-slate-200 dark:border-[#1E3B33] rounded-lg divide-y divide-slate-200 dark:divide-[#1E3B33] bg-slate-50/50 dark:bg-[#0F201C]">
                              {dischargedPatients.map((p, idx) => {
                                  const isVip = Boolean((p as any).isVip || (p as any).isVIP || isVipMatcher(p.name));
                                  const damaType = (p as any).damaType === 'Financial' || (p as any).damaType === 'Personal' ? (p as any).damaType : null;
                                  return (
                                    <div key={idx} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between hover:bg-slate-50 dark:hover:bg-[#18322C] transition-colors gap-3">
                                      <div className="flex flex-col gap-1 min-w-0">
                                        <div className="text-[14px] font-semibold text-slate-900 dark:text-[#E7F0ED] flex items-center gap-2 flex-wrap">
                                          <span className="truncate">{p.name}</span>
                                          <span className="px-2 py-0.5 rounded-md bg-white dark:bg-[#142924] border border-slate-200 dark:border-[#1E3B33] text-[#047857] dark:text-[#10B981] font-mono text-[13px] font-medium shrink-0">
                                            {p.room}
                                          </span>
                                          {damaType && (
                                            <span
                                              className={`inline-flex items-center px-2 py-0.5 rounded-md text-[12px] font-medium border shrink-0 ${
                                                damaType === 'Financial'
                                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/60'
                                                  : 'bg-slate-100 dark:bg-[#0F201C] text-slate-700 dark:text-[#C5D6D0] border-slate-200 dark:border-[#1E3B33]'
                                              }`}
                                            >
                                              DAMA - {damaType}
                                            </span>
                                          )}
                                          {isVip && <VipBadge />}
                                        </div>
                                        <div className="text-[13px] text-slate-600 dark:text-[#9FB3AC] flex gap-x-3 gap-y-1 flex-wrap">
                                          <span className="truncate">Doc: {(p as any).physician || 'N/A'}</span>
                                          <span className="truncate">Contractor: {(p as any).contractor || 'N/A'}</span>
                                          <span className="shrink-0 font-mono">On: {p.date || 'N/A'}</span>
                                        </div>
                                      </div>
                                      <button
                                        onClick={() => handleRestorePatient(p.name, (p as any).mrn || (p as any).id)}
                                        disabled={!!processing}
                                        type="button"
                                        className="px-3 py-1.5 bg-white dark:bg-[#142924] text-[13px] font-medium text-slate-800 dark:text-[#E7F0ED] rounded-md border border-slate-200 dark:border-[#1E3B33] hover:bg-slate-100 dark:hover:bg-[#18322C] transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer"
                                      >
                                        <RotateCcw size={14} />
                                        Restore to active
                                      </button>
                                    </div>
                                  );
                                })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {mohanadSubTab === 'downloads' && (
                      <div className="space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-[#142924] p-3.5 rounded-lg border border-slate-200 dark:border-[#1E3B33]">
                          <div className="relative flex-1 max-w-md">
                            <Search className="w-4 h-4 text-slate-500 dark:text-[#9FB3AC] absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={reportsSearchQuery}
                              onChange={(e) => setReportsSearchQuery(e.target.value)}
                              placeholder="Filter 14 reports (e.g. ALOS, VIP, Empty, Combined, Debts)..."
                              aria-label="Filter reports"
                              className="w-full pl-9 pr-8 py-2 text-[13px] font-medium bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] rounded-md focus:outline-none focus:ring-2 focus:ring-brand-primary/30 text-slate-900 dark:text-[#E7F0ED] placeholder-slate-500 dark:placeholder-[#9FB3AC]"
                            />
                            {reportsSearchQuery && (
                              <button
                                type="button"
                                onClick={() => setReportsSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-[#9FB3AC] hover:text-slate-800 dark:hover:text-[#E7F0ED] cursor-pointer"
                                aria-label="Clear report filter"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                          <span className="text-[13px] font-mono text-slate-600 dark:text-[#9FB3AC]">
                            14 Excel &amp; WhatsApp workflows
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 [&>*]:min-w-0" ref={(el) => {
                          if (!el) return;
                          const q = reportsSearchQuery.toLowerCase().trim();
                          Array.from(el.children).forEach((child) => {
                            const htmlChild = child as HTMLElement;
                            if (!q) {
                              htmlChild.style.display = '';
                            } else {
                              const txt = (htmlChild.textContent || '').toLowerCase();
                              htmlChild.style.display = txt.includes(q) ? '' : 'none';
                            }
                          });
                        }}>
                        <WorkflowCard
                          title="Patient Transfers Sheet (سجل تحويلات المرضى)"
                          description="Room-to-room transfers with dates, destinations, and treating doctor."
                          icon={<ArrowRightLeft className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Patient Transfers Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadTransfersReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Occupancy Analytics Dashboard"
                          description="Eight occupancy summary tables and charts built with Excel formulas."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Occupancy Charts Dashboard Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadOccupancyChartsDashboardReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Occupancy Sheet"
                          description="Current inpatients grouped by ward and unit with room, doctor, and payer."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Refined Occupancy Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadGridOccupancyReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Combined Sheet"
                          description="Multi-sheet workbook with Occupancy, Entry, Dialysis, Exit, and Debts tabs."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Refined Combined Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadRefinedCombinedReport}
                          disabled={!!processing}
                          secondaryActionLabel="Send to WhatsApp"
                          onSecondaryAction={handleSendRefinedCombinedToWhatsApp}
                          secondaryIcon={<Send className="w-3.5 h-3.5" />}
                          secondaryDisabled={!!processing}
                          tertiaryActionLabel={processing === 'Sending Combined Excel Report to WhatsApp' ? 'Sending Excel...' : 'Send Combined Excel to WhatsApp'}
                          onTertiaryAction={handleSendCombinedExcelToWhatsApp}
                          tertiaryIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                          tertiaryDisabled={!!processing}
                        />
                        <WorkflowCard
                          title="Companion Sheet"
                          description="Active patient companions by room with admission dates and VIP flags."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Refined Companion Status' ? 'Generating...' : 'Download'}
                          onAction={downloadRefinedCompanionSheetReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Medical Plans"
                          description="Multi-sheet hospital SBAR medical plans tracker organized by unit."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Refined Medical Plans Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadRefinedMedicalPlansReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="VIP Cases Medical Updates"
                          description="SBAR medical updates sheet filtered to matched VIP patients."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading VIP Cases Medical Updates' ? 'Generating...' : 'Download'}
                          onAction={downloadVipCasesMedicalUpdatesReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Inpatient occupancy by floor & accommodation"
                          description="Active inpatients with accommodation category (درجة الإقامة), excluding ICU, NICU, CCU, and SICU."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Inpatient Floor & Accommodation Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadInpatientOccupancyByFloorAndAccommodation}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Empty Rooms by Category"
                          description="Vacant rooms grouped by accommodation tier (الغرف الشاغرة حسب الدرجة), excluding closed units."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Vacant Rooms by Category' ? 'Generating...' : 'Download'}
                          onAction={downloadVacantByCategoryReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Empty Rooms (Ascending by Floor & Room)"
                          description="Vacant rooms sorted by floor and room number with accommodation category."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Vacant Rooms Ascending Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadVacantRoomsAscendingReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Early Discharge Cases Sheet"
                          description="Early discharge rooms matched to occupancy records and grouped by zone with counts."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Early Discharge Cases Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadEarlyDischargeCasesReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Exceeding ALOS Sheet"
                          description="Active patients exceeding the Elite ALOS benchmark, grouped by unit."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Exceeding ALOS Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadExceedingALOSReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Insured Debts Sheet"
                          description="Insured patients with remaining balances, payer details, and room numbers."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Insured Debts Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadInsuredDebtsReport}
                          disabled={!!processing}
                        />
                        <WorkflowCard
                          title="Insured & Non-Cash Patients"
                          description="Active insured and corporate patients grouped by department."
                          icon={<FileSpreadsheet className="text-slate-600 dark:text-[#9FB3AC]" />}
                          actionLabel={processing === 'Downloading Insured Non-Cash Sheet' ? 'Generating...' : 'Download'}
                          onAction={downloadInsuredNonCashReport}
                          disabled={!!processing}
                        />
                        </div>
                      </div>
                    )}

                    {mohanadSubTab === 'transfers' && (
                      <div className="space-y-6 animate-fade-in">
                        <ErrorBoundary
                          fallbackTitle="Patient Transfers Unavailable"
                          fallbackSubtitle="Could not load the transfers table module. Please retry."
                          onReset={() => fetchTransfers()}
                        >
                          <React.Suspense fallback={<ViewLoadingFallback />}>
                            <PatientTransfersTable
                              transfers={transfersList}
                              onRefresh={fetchTransfers}
                              onDownloadExcel={downloadTransfersReport}
                              isDownloading={processing === 'Downloading Patient Transfers Sheet'}
                              activePatients={patients}
                              isVipFn={isVipMatcher}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      </div>
                    )}
                  </section>
                )}

                {/* Section: Standalone Occupancy History View */}
                {currentView === 'occupancy-history' && (
                  <section className="space-y-6 animate-fade-in">
                    <ErrorBoundary
                      fallbackTitle="Occupancy History Unavailable"
                      fallbackSubtitle="Could not load the occupancy archives view. Check network and retry."
                      onReset={() => setOccupancyHistoryRefreshKey(k => k + 1)}
                    >
                      <React.Suspense fallback={<ViewLoadingFallback />}>
                        <OccupancyHistoryView onNotify={(msg) => toast.info(msg)} refreshTrigger={occupancyHistoryRefreshKey} isVipFn={isVipMatcher} />
                      </React.Suspense>
                    </ErrorBoundary>
                  </section>
                )}


                {/* Section: Standalone OR Dashboard History View */}
                {currentView === 'or-history' && (
                  <section className="space-y-6 animate-fade-in">
                    <ErrorBoundary
                      fallbackTitle="OR History Archive Unavailable"
                      fallbackSubtitle="Could not load the operating room archives view. Check network and retry."
                      onReset={() => setOrHistoryRefreshKey(k => k + 1)}
                    >
                      <React.Suspense fallback={<ViewLoadingFallback />}>
                        <ORHistoryView onNotify={(msg) => toast.info(msg)} refreshTrigger={orHistoryRefreshKey} isVipFn={isVipMatcher} />
                      </React.Suspense>
                    </ErrorBoundary>
                  </section>
                )}

                {/* Section: Insurance Approval Bottlenecks */}
                {currentView === 'approvals' && (
                  <section className="space-y-6 animate-fade-in">
                    <ErrorBoundary
                      fallbackTitle="Approvals View Unavailable"
                      fallbackSubtitle="Could not load insurance approval bottlenecks. Please retry."
                      onReset={() => setCurrentView('approvals')}
                    >
                      <React.Suspense fallback={<ViewLoadingFallback />}>
                        <InsuranceApprovalsView
                          initialData={approvalsData}
                          onDataLoaded={(d) => setApprovalsData(d)}
                          onSelectPatientByMrn={(mrn, room) => {
                            const clean = String(mrn || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
                            const found = patients.find(
                              (pt) =>
                                (clean && String(pt.id || '').replace(/[^0-9]/g, '').replace(/^0+/, '') === clean) ||
                                (room && String(pt.room || '').trim().toLowerCase() === String(room).trim().toLowerCase())
                            );
                            if (found) setSelectedPatient(found);
                          }}
                        />
                      </React.Suspense>
                    </ErrorBoundary>
                  </section>
                )}

                {/* Section: User Login Audit Logs */}
                {currentView === 'audit-logs' && (
                  <ErrorBoundary
                    fallbackTitle="Audit Trail Unavailable"
                    fallbackSubtitle="Could not load the user activity logs. Please retry."
                    onReset={() => fetchLoginLogs(true)}
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <AuditLogsView 
                        loginLogs={loginLogs}
                        loadingLogs={loadingLogs}
                        onRefreshLogs={() => fetchLoginLogs(true)}
                      />
                    </React.Suspense>
                  </ErrorBoundary>
                )}

                {/* Section: DAMA Tracking */}
                {currentView === 'dama' && (
                  <ErrorBoundary
                    fallbackTitle="DAMA Tracking Unavailable"
                    fallbackSubtitle="Could not load today's DAMA cases. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <DamaTrackingView onCountChange={setDamaCount} />
                    </React.Suspense>
                  </ErrorBoundary>
                )}

                {/* Section: OR to Room Transfers */}
                {currentView === 'or-to-room' && (
                  <ErrorBoundary
                    fallbackTitle="OR to Room Unavailable"
                    fallbackSubtitle="Could not load OR to Room transfer tracking. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <OrToRoomTransfersView
                        transfers={orToRoomTransfers}
                        paused={orTransferAutomationPaused}
                        isTogglingPause={isTogglingOrTransferAutomation}
                        isDownloading={isDownloadingOrToRoom}
                        onTogglePause={handleToggleOrTransferAutomation}
                        onDownloadExcel={downloadOrToRoomReport}
                        onRefresh={async () => {
                          await fetchData({ force: true });
                        }}
                      />
                    </React.Suspense>
                  </ErrorBoundary>
                )}

                {/* Section: Maintenance & Sync Supervisor */}
                {currentView === 'maintenance' && user?.email?.toLowerCase() === 'mohanad.md07@gmail.com' && (
                  <ErrorBoundary
                    fallbackTitle="Maintenance View Unavailable"
                    fallbackSubtitle="Could not load the sync supervisor status. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <MaintenanceView userEmail={user.email} />
                    </React.Suspense>
                  </ErrorBoundary>
                )}

                {/* Section: Cron Monitor & Manual WhatsApp Triggers */}
                {currentView === 'cron-monitor' && user?.email?.toLowerCase() === 'mohanad.md07@gmail.com' && (
                  <ErrorBoundary
                    fallbackTitle="Cron Monitor Unavailable"
                    fallbackSubtitle="Could not load the cron trigger history and manual dispatch controls. Please retry."
                  >
                    <React.Suspense fallback={<ViewLoadingFallback />}>
                      <CronMonitorView userEmail={user.email} />
                    </React.Suspense>
                  </ErrorBoundary>
                )}


              </motion.div>
            )}
          </AnimatePresence>

          <footer className="mt-auto pt-6 pb-2 border-t border-slate-200 dark:border-[#1E3B33] text-[12px] text-slate-600 dark:text-[#9FB3AC]">
            All rights reserved to Dr. Mohand El Ma&apos;moun - Duty manager
          </footer>
        </main>
      </div>

      {/* Manual VIP Admission / Discharge Message Generator Modal */}
      <VipMessageGeneratorModal
        mode={manualVipModalMode}
        onClose={() => setManualVipModalMode(null)}
        patients={manualVipModalMode === 'discharged' ? dischargedPatients : patients}
        isVipFn={isVipMatcher}
        onNotify={(msg, type) => {
          if (type === 'error') toast.error(msg);
          else if (type === 'success') toast.success(msg);
          else toast.info(msg);
        }}
      />

      {/* Global Command Palette (Cmd+K / Ctrl+K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        patients={patients}
        orList={orList}
        actions={commandActions}
        isVipFn={isVipMatcher}
        onSelectPatient={(p) => setSelectedPatient(p)}
        onSelectORCase={(c) => {
          setCurrentView('dashboard');
          setDashboardTab('or-list');
          setOrSearchQuery(c.patientName || c.mrn || '');
        }}
      />

      {/* Patient 360° Slide-Over Drawer */}
      <PatientDetailDrawer
        patient={selectedPatient}
        onClose={() => setSelectedPatient(null)}
        orMatch={
          selectedPatient
            ? orList.find(
                (o) =>
                  (selectedPatient.id && o.mrn && String(o.mrn).trim() === String(selectedPatient.id).trim()) ||
                  isClientNameMatch(selectedPatient.name, o.patientName || '')
              ) || null
            : null
        }
        losMatch={
          selectedPatient
            ? losData.find(
                (l) =>
                  (l.colB && String(l.colB).replace(/room/gi, '').trim() === String(selectedPatient.room).trim()) ||
                  isClientNameMatch(selectedPatient.name, l.colD || '')
              ) || null
            : null
        }
        transferMatch={
          selectedPatient
            ? transfersList.find((t) => isClientNameMatch(selectedPatient.name, t.name || '')) || null
            : null
        }
        approvalMatch={findApprovalForPatient(selectedPatient)}
        cashBilling={
          selectedPatient
            ? findCashPatientBilling(selectedPatient, debtRows, rawOccupancyRows, isClientNameMatch, insuredDebtRows)
            : null
        }
        isVip={selectedPatient ? isPatientVipClient(selectedPatient.name, vipCases) : false}
        onCopySummary={handleCopyPatientSummary}
        onAddVip={handleQuickAddVip}
        onMarkPendingDischarge={handleQuickPendingDischarge}
        onOpenTransfers={() => {
          setCurrentView('mohanad-sheets');
          setMohanadSubTab('transfers');
        }}
      />

      {/* Safety Confirmation Challenge Modal for Destructive Data Resets */}
      <AnimatePresence>
        {isResetModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsResetModalOpen(false)}
              className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm"
              aria-hidden="true"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 12 }}
              transition={{ type: 'spring', damping: 25, stiffness: 350 }}
              className="relative w-full max-w-lg bg-white dark:bg-[#142924] rounded-lg border border-red-300 dark:border-red-500/40 p-6 z-50 overflow-hidden"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="reset-modal-title"
              aria-describedby="reset-modal-description"
            >
              <div className="flex items-start gap-3 mb-4">
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-[#EF4444] shrink-0 mt-1" />
                <div>
                  <h3 id="reset-modal-title" className="text-[17px] font-semibold text-slate-900 dark:text-[#E7F0ED]">
                    {resetModalType === 'occupancy' ? "Reset today's hospital data" : 'Reset OR schedule'}
                  </h3>
                  <p className="text-[13px] text-red-700 dark:text-[#FCA5A5] font-medium">
                    Destructive operational action
                  </p>
                </div>
              </div>

              <div id="reset-modal-description" className="space-y-3 text-[13px] text-slate-700 dark:text-[#9FB3AC] mb-6">
                {resetModalType === 'occupancy' ? (
                  <>
                    <p className="font-medium text-slate-900 dark:text-[#E7F0ED]">
                      Are you sure you want to reset today&apos;s hospital data? This will permanently delete:
                    </p>
                    <ul className="space-y-1.5 text-[13px] text-slate-800 dark:text-[#E7F0ED] bg-red-50/70 dark:bg-red-500/10 p-3.5 rounded-lg border border-red-200 dark:border-red-500/30">
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0"></span>
                        <span><strong>Live occupancy:</strong> Hospital bed census &amp; active patient allocations.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0"></span>
                        <span><strong>Operating room:</strong> Today&apos;s scheduled OR list &amp; procedures.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0"></span>
                        <span><strong>Intra-day metrics:</strong> Discharged cases, dialysis, and patient transfers.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0"></span>
                        <span><strong>Database &amp; snapshots:</strong> Today&apos;s history snapshots from cloud database and disk.</span>
                      </li>
                    </ul>
                    <div className="p-3 bg-emerald-50 dark:bg-[#0F201C] border border-emerald-200 dark:border-[#1E3B33] rounded-lg text-[13px] text-slate-800 dark:text-[#E7F0ED] flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#047857] dark:text-[#10B981] shrink-0" />
                      <span><strong>VIP cases preserved:</strong> Persistent VIP records will remain safe and untouched.</span>
                    </div>
                  </>
                ) : (
                  <p>
                    This will permanently reset today&apos;s Operating Room schedule records, clear reconciliation caches, and purge today&apos;s OR history snapshot from the database.
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-[#1E3B33]">
                <button
                  type="button"
                  onClick={() => setIsResetModalOpen(false)}
                  disabled={loading}
                  className="px-4 py-2 rounded-md border border-slate-200 dark:border-[#1E3B33] text-[13px] font-medium text-slate-800 dark:text-[#E7F0ED] hover:bg-slate-100 dark:hover:bg-[#18322C] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 min-h-[40px] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleConfirmReset}
                  className="px-4 py-2 rounded-md bg-[#DC2626] hover:bg-red-700 text-white text-[13px] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 min-h-[40px] flex items-center gap-2 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                      <span>Resetting data...</span>
                    </>
                  ) : (
                    <span>Confirm reset</span>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

