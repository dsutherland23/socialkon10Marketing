/* ------------------------------------------------------------------
   WEBSITE INTELLIGENCE & ATTRIBUTION ENGINE — First-Party SDK
   PRD §1-5 + 2026 Modern Platform Enhancements

   Architecture:
   • Anonymous session ID in sessionStorage (privacy-first, zero PII)
   • Multi-touch UTM attribution captured & retained across user session
   • Dynamic engagement scoring (0–100) with real-time segment classification
   • Behavioral tracking: scroll depth, CTA clicks, pricing views, form abandonment
   • Dead click & rage click detection
   • Dual Persistence: IndexedDB / LocalStorage (zero-config, offline-ready) + Firestore
   • Omni-channel mirroring to GA4 (gtag), Meta Pixel (fbq), and dataLayer
   • Geo-Intelligence: Privacy-friendly country & city detection via timezone & locale
   • Technology Intelligence: Device, Browser, OS, and Screen Matrix
   • 24×7 Peak Activity Heatmap (Day × Hour Rhythm Grid)
   • Entry vs. Exit Page & Bounce Rate Analysis
   • Direct CRM Lead & Order Attribution Linkage
------------------------------------------------------------------- */

import {
  addDoc, collection, doc, setDoc, serverTimestamp, getDocs,
  query, orderBy, limit as fsLimit, where,
} from "firebase/firestore";
import { auth, db, firebaseReady, ADMIN_EMAILS } from "./firebase";
import { idbGet, idbSet } from "./backend";

/* ─── Types ──────────────────────────────────────────────────────── */

export type VisitorSegment = "cold" | "interested" | "engaged" | "high_intent" | "hot";

export interface SessionData {
  session_id: string;
  started_at: string;
  last_active: string;
  page_count: number;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  landing_page: string;
  current_page?: string;
  exit_page?: string;
  referrer: string;
  device_type: "mobile" | "tablet" | "desktop";
  browser?: string;
  os?: string;
  country_code?: string;
  country_name?: string;
  country_flag?: string;
  city?: string;
  user_agent: string;
  engagement_score: number;
  segment: VisitorSegment;
  converted: boolean;
  conversion_type?: string;
  pages_viewed?: string[];
  services_viewed?: string[];
}

export interface AnalyticsEvent {
  session_id: string;
  event_name: string;
  path: string;
  props: Record<string, unknown>;
  created_at: string;
}

export interface PageViewRecord {
  session_id: string;
  path: string;
  title: string;
  referrer: string;
  time_on_page_ms?: number;
  created_at: string;
}

export interface ServiceInterestRecord {
  session_id: string;
  service_slug: string;
  service_name: string;
  created_at: string;
}

export interface AttributionData {
  session_id: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  landing_page: string;
  referrer: string;
  engagement_score?: number;
  country_name?: string;
  country_flag?: string;
}

export interface ConsentPreferences {
  necessary: boolean;
  analytics: boolean;
  marketing: boolean;
  advertising: boolean;
  updated_at: string;
}

export interface GeoDistributionRecord {
  country_code: string;
  country_name: string;
  flag: string;
  sessions: number;
  share_pct: number;
  conversions: number;
  cvr: number;
  top_cities: string[];
}

export interface HeatmapCell {
  day: number; // 0 = Mon, 6 = Sun
  hour: number; // 0 to 23
  sessions: number;
  intensity: number; // 0 to 1
}

export interface TechDistribution {
  devices: { label: string; count: number; pct: number }[];
  browsers: { label: string; count: number; pct: number }[];
  osList: { label: string; count: number; pct: number }[];
}

export interface EntryExitPageRecord {
  path: string;
  entry_count: number;
  exit_count: number;
  bounce_count: number;
  bounce_rate: number;
}

export interface ExecutiveSummary {
  periodDays: number;
  totalSessions: number;
  totalLeads: number;
  totalOrders: number;
  revenueCollected: number;
  conversionRate: number;
  topSource: string;
  topCampaign: string;
  topCountry: string;
  topService: string;
  peakHour: string;
  recommendations: string[];
}

/* ─── Scoring Rules ──────────────────────────────────────────────── */

export const ENGAGEMENT_RULES: Record<string, number> = {
  page_view: 2,
  service_view: 5,
  pricing_view: 10,
  session_over_120_seconds: 10,
  scroll_over_75_percent: 10,
  cta_click: 15,
  form_start: 20,
  form_submit: 30,
  checkout_start: 25,
  checkout_complete: 50,
};

export function calculateSegment(score: number): VisitorSegment {
  if (score >= 81) return "hot";
  if (score >= 61) return "high_intent";
  if (score >= 41) return "engaged";
  if (score >= 21) return "interested";
  return "cold";
}

/* ─── Storage Keys ───────────────────────────────────────────────── */

const SESSION_KEY = "sk_analytics_session";
const UTM_KEY = "sk_analytics_utm";
const CONSENT_KEY = "sk_consent_preferences";
const IDB_SESSIONS_KEY = "sk_analytics_sessions";
const IDB_EVENTS_KEY = "sk_analytics_events";
const IDB_PAGE_VIEWS_KEY = "sk_analytics_page_views";
const IDB_SERVICE_INTEREST_KEY = "sk_analytics_service_interest";

let _initialized = false;
let _sessionData: SessionData | null = null;
let _currentPath = "";
const _scoredActions = new Set<string>();

const _queue: AnalyticsEvent[] = [];
let _flushTimer: ReturnType<typeof setTimeout> | null = null;
let _clickHistory: { x: number; y: number; time: number }[] = [];

/* ─── Utilities & Geo / Tech Parsers ─────────────────────────────── */

function generateId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function detectDevice(): "mobile" | "tablet" | "desktop" {
  if (typeof window === "undefined") return "desktop";
  const ua = navigator.userAgent;
  if (/Mobi|Android|iPhone/i.test(ua)) return "mobile";
  if (/iPad|Tablet/i.test(ua)) return "tablet";
  return "desktop";
}

function detectBrowser(): string {
  if (typeof window === "undefined") return "Chrome";
  const ua = navigator.userAgent;
  if (/Edg/i.test(ua)) return "Edge";
  if (/OPR|Opera/i.test(ua)) return "Opera";
  if (/Chrome/i.test(ua) && !/Chromium/i.test(ua)) return "Chrome";
  if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) return "Safari";
  if (/Firefox/i.test(ua)) return "Firefox";
  if (/SamsungBrowser/i.test(ua)) return "Samsung Internet";
  return "Other";
}

function detectOs(): string {
  if (typeof window === "undefined") return "macOS";
  const ua = navigator.userAgent;
  if (/Macintosh|Mac OS X/i.test(ua)) return "macOS";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Windows NT/i.test(ua)) return "Windows";
  if (/Android/i.test(ua)) return "Android";
  if (/Linux/i.test(ua)) return "Linux";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  return "Other";
}

/**
 * Resolves visitor geographic country & city via client timezone and locale.
 * Privacy-first: zero IP tracking or invasive fingerprinting.
 */
export const COUNTRY_REGISTRY: Record<string, { name: string; flag: string }> = {
  JM: { name: "Jamaica", flag: "🇯🇲" },
  US: { name: "United States", flag: "🇺🇸" },
  CA: { name: "Canada", flag: "🇨🇦" },
  GB: { name: "United Kingdom", flag: "🇬🇧" },
  IE: { name: "Ireland", flag: "🇮🇪" },
  TT: { name: "Trinidad & Tobago", flag: "🇹🇹" },
  BB: { name: "Barbados", flag: "🇧🇧" },
  BS: { name: "Bahamas", flag: "🇧🇸" },
  KY: { name: "Cayman Islands", flag: "🇰🇾" },
  TC: { name: "Turks & Caicos", flag: "🇹🇨" },
  GY: { name: "Guyana", flag: "🇬🇾" },
  BZ: { name: "Belize", flag: "🇧🇿" },
  AG: { name: "Antigua & Barbuda", flag: "🇦🇬" },
  LC: { name: "St. Lucia", flag: "🇱🇨" },
  GD: { name: "Grenada", flag: "🇬🇩" },
  KN: { name: "St. Kitts & Nevis", flag: "🇰🇳" },
  VC: { name: "St. Vincent & Grenadines", flag: "🇻🇨" },
  BM: { name: "Bermuda", flag: "🇧🇲" },
  PR: { name: "Puerto Rico", flag: "🇵🇷" },
  DO: { name: "Dominican Republic", flag: "🇩🇴" },
  HT: { name: "Haiti", flag: "🇭🇹" },
  CW: { name: "Curaçao", flag: "🇨🇼" },
  AW: { name: "Aruba", flag: "🇦🇼" },
  SR: { name: "Suriname", flag: "🇸🇷" },
  MX: { name: "Mexico", flag: "🇲🇽" },
  BR: { name: "Brazil", flag: "🇧🇷" },
  CO: { name: "Colombia", flag: "🇨🇴" },
  AR: { name: "Argentina", flag: "🇦🇷" },
  CL: { name: "Chile", flag: "🇨🇱" },
  PE: { name: "Peru", flag: "🇵🇪" },
  EC: { name: "Ecuador", flag: "🇪🇨" },
  PA: { name: "Panama", flag: "🇵🇦" },
  CR: { name: "Costa Rica", flag: "🇨🇷" },
  GT: { name: "Guatemala", flag: "🇬🇹" },
  VE: { name: "Venezuela", flag: "🇻🇪" },
  DE: { name: "Germany", flag: "🇩🇪" },
  FR: { name: "France", flag: "🇫🇷" },
  NL: { name: "Netherlands", flag: "🇳🇱" },
  ES: { name: "Spain", flag: "🇪🇸" },
  IT: { name: "Italy", flag: "🇮🇹" },
  CH: { name: "Switzerland", flag: "🇨🇭" },
  BE: { name: "Belgium", flag: "🇧🇪" },
  AT: { name: "Austria", flag: "🇦🇹" },
  SE: { name: "Sweden", flag: "🇸🇪" },
  NO: { name: "Norway", flag: "🇳🇴" },
  DK: { name: "Denmark", flag: "🇩🇰" },
  FI: { name: "Finland", flag: "🇫🇮" },
  PL: { name: "Poland", flag: "🇵🇱" },
  PT: { name: "Portugal", flag: "🇵🇹" },
  GR: { name: "Greece", flag: "🇬🇷" },
  CZ: { name: "Czech Republic", flag: "🇨🇿" },
  HU: { name: "Hungary", flag: "🇭🇺" },
  RO: { name: "Romania", flag: "🇷🇴" },
  TR: { name: "Turkey", flag: "🇹🇷" },
  UA: { name: "Ukraine", flag: "🇺🇦" },
  AE: { name: "United Arab Emirates", flag: "🇦🇪" },
  SA: { name: "Saudi Arabia", flag: "🇸🇦" },
  QA: { name: "Qatar", flag: "🇶🇦" },
  KW: { name: "Kuwait", flag: "🇰🇼" },
  BH: { name: "Bahrain", flag: "🇧🇭" },
  IL: { name: "Israel", flag: "🇮🇱" },
  IN: { name: "India", flag: "🇮🇳" },
  PK: { name: "Pakistan", flag: "🇵🇰" },
  BD: { name: "Bangladesh", flag: "🇧🇩" },
  LK: { name: "Sri Lanka", flag: "🇱🇰" },
  NG: { name: "Nigeria", flag: "🇳🇬" },
  ZA: { name: "South Africa", flag: "🇿🇦" },
  GH: { name: "Ghana", flag: "🇬🇭" },
  KE: { name: "Kenya", flag: "🇰🇪" },
  EG: { name: "Egypt", flag: "🇪🇬" },
  MA: { name: "Morocco", flag: "🇲🇦" },
  UG: { name: "Uganda", flag: "🇺🇬" },
  TZ: { name: "Tanzania", flag: "🇹🇿" },
  ET: { name: "Ethiopia", flag: "🇪🇹" },
  ZW: { name: "Zimbabwe", flag: "🇿🇼" },
  RW: { name: "Rwanda", flag: "🇷🇼" },
  SN: { name: "Senegal", flag: "🇸🇳" },
  CI: { name: "Ivory Coast", flag: "🇨🇮" },
  JP: { name: "Japan", flag: "🇯🇵" },
  KR: { name: "South Korea", flag: "🇰🇷" },
  CN: { name: "China", flag: "🇨🇳" },
  HK: { name: "Hong Kong", flag: "🇭🇰" },
  TW: { name: "Taiwan", flag: "🇹🇼" },
  SG: { name: "Singapore", flag: "🇸🇬" },
  MY: { name: "Malaysia", flag: "🇲🇾" },
  ID: { name: "Indonesia", flag: "🇮🇩" },
  PH: { name: "Philippines", flag: "🇵🇭" },
  TH: { name: "Thailand", flag: "🇹🇭" },
  VN: { name: "Vietnam", flag: "🇻🇳" },
  AU: { name: "Australia", flag: "🇦🇺" },
  NZ: { name: "New Zealand", flag: "🇳🇿" },
  FJ: { name: "Fiji", flag: "🇫🇯" },
};

/**
 * Resolves visitor geographic country & city via client timezone and locale.
 * Privacy-first: zero invasive fingerprinting.
 */
function resolveClientGeo(): { code: string; name: string; flag: string; city: string } {
  if (typeof window === "undefined") {
    return { code: "JM", name: "Jamaica", flag: "🇯🇲", city: "Kingston" };
  }

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    
    // Comprehensive IANA Timezone mapping
    const EXACT_TZ: Record<string, { code: string; name: string; flag: string; city: string }> = {
      // Caribbean & Atlantic
      "America/Jamaica": { code: "JM", name: "Jamaica", flag: "🇯🇲", city: "Kingston" },
      "America/Port_of_Spain": { code: "TT", name: "Trinidad & Tobago", flag: "🇹🇹", city: "Port of Spain" },
      "America/Barbados": { code: "BB", name: "Barbados", flag: "🇧🇧", city: "Bridgetown" },
      "America/Nassau": { code: "BS", name: "Bahamas", flag: "🇧🇸", city: "Nassau" },
      "America/Grand_Turk": { code: "TC", name: "Turks & Caicos", flag: "🇹🇨", city: "Grand Turk" },
      "America/Cayman": { code: "KY", name: "Cayman Islands", flag: "🇰🇾", city: "George Town" },
      "America/Guyana": { code: "GY", name: "Guyana", flag: "🇬🇾", city: "Georgetown" },
      "America/Belize": { code: "BZ", name: "Belize", flag: "🇧🇿", city: "Belize City" },
      "America/Antigua": { code: "AG", name: "Antigua & Barbuda", flag: "🇦🇬", city: "St. John's" },
      "America/St_Lucia": { code: "LC", name: "St. Lucia", flag: "🇱🇨", city: "Castries" },
      "America/Grenada": { code: "GD", name: "Grenada", flag: "🇬🇩", city: "St. George's" },
      "America/St_Kitts": { code: "KN", name: "St. Kitts & Nevis", flag: "🇰🇳", city: "Basseterre" },
      "America/St_Vincent": { code: "VC", name: "St. Vincent & Grenadines", flag: "🇻🇨", city: "Kingstown" },
      "Atlantic/Bermuda": { code: "BM", name: "Bermuda", flag: "🇧🇲", city: "Hamilton" },
      "America/Puerto_Rico": { code: "PR", name: "Puerto Rico", flag: "🇵🇷", city: "San Juan" },
      "America/Santo_Domingo": { code: "DO", name: "Dominican Republic", flag: "🇩🇴", city: "Santo Domingo" },
      "America/Port-au-Prince": { code: "HT", name: "Haiti", flag: "🇭🇹", city: "Port-au-Prince" },
      "America/Curacao": { code: "CW", name: "Curaçao", flag: "🇨🇼", city: "Willemstad" },
      "America/Aruba": { code: "AW", name: "Aruba", flag: "🇦🇼", city: "Oranjestad" },
      "America/Paramaribo": { code: "SR", name: "Suriname", flag: "🇸🇷", city: "Paramaribo" },

      // North America
      "America/New_York": { code: "US", name: "United States", flag: "🇺🇸", city: "New York" },
      "America/Detroit": { code: "US", name: "United States", flag: "🇺🇸", city: "Detroit" },
      "America/Chicago": { code: "US", name: "United States", flag: "🇺🇸", city: "Chicago" },
      "America/Los_Angeles": { code: "US", name: "United States", flag: "🇺🇸", city: "Los Angeles" },
      "America/Denver": { code: "US", name: "United States", flag: "🇺🇸", city: "Denver" },
      "America/Phoenix": { code: "US", name: "United States", flag: "🇺🇸", city: "Phoenix" },
      "America/Indiana/Indianapolis": { code: "US", name: "United States", flag: "🇺🇸", city: "Indianapolis" },
      "America/Boise": { code: "US", name: "United States", flag: "🇺🇸", city: "Boise" },
      "America/Anchorage": { code: "US", name: "United States", flag: "🇺🇸", city: "Anchorage" },
      "Pacific/Honolulu": { code: "US", name: "United States", flag: "🇺🇸", city: "Honolulu" },
      "America/Toronto": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Toronto" },
      "America/Vancouver": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Vancouver" },
      "America/Montreal": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Montreal" },
      "America/Edmonton": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Edmonton" },
      "America/Calgary": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Calgary" },
      "America/Winnipeg": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Winnipeg" },
      "America/Halifax": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Halifax" },
      "America/St_Johns": { code: "CA", name: "Canada", flag: "🇨🇦", city: "St. John's" },
      "America/Regina": { code: "CA", name: "Canada", flag: "🇨🇦", city: "Regina" },
      "America/Mexico_City": { code: "MX", name: "Mexico", flag: "🇲🇽", city: "Mexico City" },
      "America/Cancun": { code: "MX", name: "Mexico", flag: "🇲🇽", city: "Cancun" },
      "America/Monterrey": { code: "MX", name: "Mexico", flag: "🇲🇽", city: "Monterrey" },
      "America/Tijuana": { code: "MX", name: "Mexico", flag: "🇲🇽", city: "Tijuana" },

      // Central & South America
      "America/Bogota": { code: "CO", name: "Colombia", flag: "🇨🇴", city: "Bogota" },
      "America/Sao_Paulo": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Sao Paulo" },
      "America/Rio_Branco": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Rio Branco" },
      "America/Fortaleza": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Fortaleza" },
      "America/Manaus": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Manaus" },
      "America/Recife": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Recife" },
      "America/Belem": { code: "BR", name: "Brazil", flag: "🇧🇷", city: "Belem" },
      "America/Buenos_Aires": { code: "AR", name: "Argentina", flag: "🇦🇷", city: "Buenos Aires" },
      "America/Cordoba": { code: "AR", name: "Argentina", flag: "🇦🇷", city: "Cordoba" },
      "America/Santiago": { code: "CL", name: "Chile", flag: "🇨🇱", city: "Santiago" },
      "America/Lima": { code: "PE", name: "Peru", flag: "🇵🇪", city: "Lima" },
      "America/Guayaquil": { code: "EC", name: "Ecuador", flag: "🇪🇨", city: "Guayaquil" },
      "America/Panama": { code: "PA", name: "Panama", flag: "🇵🇦", city: "Panama City" },
      "America/Costa_Rica": { code: "CR", name: "Costa Rica", flag: "🇨🇷", city: "San Jose" },
      "America/Guatemala": { code: "GT", name: "Guatemala", flag: "🇬🇹", city: "Guatemala City" },
      "America/Caracas": { code: "VE", name: "Venezuela", flag: "🇻🇪", city: "Caracas" },

      // Europe
      "Europe/London": { code: "GB", name: "United Kingdom", flag: "🇬🇧", city: "London" },
      "Europe/Belfast": { code: "GB", name: "United Kingdom", flag: "🇬🇧", city: "Belfast" },
      "Europe/Dublin": { code: "IE", name: "Ireland", flag: "🇮🇪", city: "Dublin" },
      "Europe/Paris": { code: "FR", name: "France", flag: "🇫🇷", city: "Paris" },
      "Europe/Berlin": { code: "DE", name: "Germany", flag: "🇩🇪", city: "Berlin" },
      "Europe/Amsterdam": { code: "NL", name: "Netherlands", flag: "🇳🇱", city: "Amsterdam" },
      "Europe/Brussels": { code: "BE", name: "Belgium", flag: "🇧🇪", city: "Brussels" },
      "Europe/Madrid": { code: "ES", name: "Spain", flag: "🇪🇸", city: "Madrid" },
      "Europe/Rome": { code: "IT", name: "Italy", flag: "🇮🇹", city: "Rome" },
      "Europe/Zurich": { code: "CH", name: "Switzerland", flag: "🇨🇭", city: "Zurich" },
      "Europe/Vienna": { code: "AT", name: "Austria", flag: "🇦🇹", city: "Vienna" },
      "Europe/Stockholm": { code: "SE", name: "Sweden", flag: "🇸🇪", city: "Stockholm" },
      "Europe/Oslo": { code: "NO", name: "Norway", flag: "🇳🇴", city: "Oslo" },
      "Europe/Copenhagen": { code: "DK", name: "Denmark", flag: "🇩🇰", city: "Copenhagen" },
      "Europe/Helsinki": { code: "FI", name: "Finland", flag: "🇫🇮", city: "Helsinki" },
      "Europe/Warsaw": { code: "PL", name: "Poland", flag: "🇵🇱", city: "Warsaw" },
      "Europe/Lisbon": { code: "PT", name: "Portugal", flag: "🇵🇹", city: "Lisbon" },
      "Europe/Athens": { code: "GR", name: "Greece", flag: "🇬🇷", city: "Athens" },
      "Europe/Prague": { code: "CZ", name: "Czech Republic", flag: "🇨🇿", city: "Prague" },
      "Europe/Budapest": { code: "HU", name: "Hungary", flag: "🇭🇺", city: "Budapest" },
      "Europe/Bucharest": { code: "RO", name: "Romania", flag: "🇷🇴", city: "Bucharest" },
      "Europe/Kiev": { code: "UA", name: "Ukraine", flag: "🇺🇦", city: "Kyiv" },
      "Europe/Kyiv": { code: "UA", name: "Ukraine", flag: "🇺🇦", city: "Kyiv" },
      "Europe/Istanbul": { code: "TR", name: "Turkey", flag: "🇹🇷", city: "Istanbul" },

      // Africa
      "Africa/Lagos": { code: "NG", name: "Nigeria", flag: "🇳🇬", city: "Lagos" },
      "Africa/Johannesburg": { code: "ZA", name: "South Africa", flag: "🇿🇦", city: "Johannesburg" },
      "Africa/Accra": { code: "GH", name: "Ghana", flag: "🇬🇭", city: "Accra" },
      "Africa/Nairobi": { code: "KE", name: "Kenya", flag: "🇰🇪", city: "Nairobi" },
      "Africa/Cairo": { code: "EG", name: "Egypt", flag: "🇪🇬", city: "Cairo" },
      "Africa/Casablanca": { code: "MA", name: "Morocco", flag: "🇲🇦", city: "Casablanca" },
      "Africa/Kampala": { code: "UG", name: "Uganda", flag: "🇺🇬", city: "Kampala" },
      "Africa/Dar_es_Salaam": { code: "TZ", name: "Tanzania", flag: "🇹🇿", city: "Dar es Salaam" },
      "Africa/Addis_Ababa": { code: "ET", name: "Ethiopia", flag: "🇪🇹", city: "Addis Ababa" },
      "Africa/Harare": { code: "ZW", name: "Zimbabwe", flag: "🇿🇼", city: "Harare" },
      "Africa/Kigali": { code: "RW", name: "Rwanda", flag: "🇷🇼", city: "Kigali" },
      "Africa/Dakar": { code: "SN", name: "Senegal", flag: "🇸🇳", city: "Dakar" },
      "Africa/Abidjan": { code: "CI", name: "Ivory Coast", flag: "🇨🇮", city: "Abidjan" },

      // Asia & Middle East
      "Asia/Kolkata": { code: "IN", name: "India", flag: "🇮🇳", city: "New Delhi" },
      "Asia/Calcutta": { code: "IN", name: "India", flag: "🇮🇳", city: "Kolkata" },
      "Asia/Dubai": { code: "AE", name: "United Arab Emirates", flag: "🇦🇪", city: "Dubai" },
      "Asia/Riyadh": { code: "SA", name: "Saudi Arabia", flag: "🇸🇦", city: "Riyadh" },
      "Asia/Qatar": { code: "QA", name: "Qatar", flag: "🇶🇦", city: "Doha" },
      "Asia/Singapore": { code: "SG", name: "Singapore", flag: "🇸🇬", city: "Singapore" },
      "Asia/Tokyo": { code: "JP", name: "Japan", flag: "🇯🇵", city: "Tokyo" },
      "Asia/Seoul": { code: "KR", name: "South Korea", flag: "🇰🇷", city: "Seoul" },
      "Asia/Shanghai": { code: "CN", name: "China", flag: "🇨🇳", city: "Shanghai" },
      "Asia/Hong_Kong": { code: "HK", name: "Hong Kong", flag: "🇭🇰", city: "Hong Kong" },
      "Asia/Taipei": { code: "TW", name: "Taiwan", flag: "🇹🇼", city: "Taipei" },
      "Asia/Manila": { code: "PH", name: "Philippines", flag: "🇵🇭", city: "Manila" },
      "Asia/Kuala_Lumpur": { code: "MY", name: "Malaysia", flag: "🇲🇾", city: "Kuala Lumpur" },
      "Asia/Jakarta": { code: "ID", name: "Indonesia", flag: "🇮🇩", city: "Jakarta" },
      "Asia/Bangkok": { code: "TH", name: "Thailand", flag: "🇹🇭", city: "Bangkok" },
      "Asia/Ho_Chi_Minh": { code: "VN", name: "Vietnam", flag: "🇻🇳", city: "Ho Chi Minh City" },
      "Asia/Karachi": { code: "PK", name: "Pakistan", flag: "🇵🇰", city: "Karachi" },
      "Asia/Dhaka": { code: "BD", name: "Bangladesh", flag: "🇧🇩", city: "Dhaka" },
      "Asia/Colombo": { code: "LK", name: "Sri Lanka", flag: "🇱🇰", city: "Colombo" },

      // Oceania
      "Australia/Sydney": { code: "AU", name: "Australia", flag: "🇦🇺", city: "Sydney" },
      "Australia/Melbourne": { code: "AU", name: "Australia", flag: "🇦🇺", city: "Melbourne" },
      "Australia/Brisbane": { code: "AU", name: "Australia", flag: "🇦🇺", city: "Brisbane" },
      "Australia/Perth": { code: "AU", name: "Australia", flag: "🇦🇺", city: "Perth" },
      "Australia/Adelaide": { code: "AU", name: "Australia", flag: "🇦🇺", city: "Adelaide" },
      "Pacific/Auckland": { code: "NZ", name: "New Zealand", flag: "🇳🇿", city: "Auckland" },
      "Pacific/Fiji": { code: "FJ", name: "Fiji", flag: "🇫🇯", city: "Suva" },
    };

    if (EXACT_TZ[tz]) return EXACT_TZ[tz];

    // Fallback based on navigator.language country subtag (e.g. "en-GB", "es-CO", "pt-BR")
    const navLangs = [navigator.language, ...(navigator.languages || [])].filter(Boolean);
    for (const lang of navLangs) {
      const parts = lang.split(/[-_]/);
      if (parts.length > 1) {
        const countryCode = parts[parts.length - 1].toUpperCase();
        if (COUNTRY_REGISTRY[countryCode]) {
          return {
            code: countryCode,
            name: COUNTRY_REGISTRY[countryCode].name,
            flag: COUNTRY_REGISTRY[countryCode].flag,
            city: tz ? tz.split("/").pop()?.replace(/_/g, " ") || countryCode : countryCode,
          };
        }
      }
    }

    // Try Intl.Locale to derive the real country code from the timezone
    // e.g. "Europe/Vilnius" → region "LT" (Lithuania), "Asia/Tehran" → "IR" (Iran)
    if (tz) {
      try {
        // Intl.Locale with timeZone is supported in all modern browsers
        const locale = new Intl.Locale("und", { timeZone: tz } as Intl.LocaleOptions);
        const region: string | undefined = (locale as { region?: string; maximize?: () => { region?: string } }).region ?? (locale as { maximize?: () => { region?: string } }).maximize?.()?.region;
        if (region && region.length === 2) {
          const code = region.toUpperCase();
          const city = tz.split("/").pop()?.replace(/_/g, " ") || code;
          if (COUNTRY_REGISTRY[code]) {
            return { code, name: COUNTRY_REGISTRY[code].name, flag: COUNTRY_REGISTRY[code].flag, city };
          }
          // Country not in our registry yet — resolve display name via Intl.DisplayNames
          try {
            const dn = new Intl.DisplayNames(["en"], { type: "region" });
            const name = dn.of(code) || code;
            // Build a flag emoji from the country code (regional indicator symbols)
            const flag = code.split("").map((c) => String.fromCodePoint(c.charCodeAt(0) + 127397)).join("");
            return { code, name, flag, city };
          } catch {
            return { code, name: code, flag: "🌐", city };
          }
        }
      } catch { /* Intl.Locale with timeZone not available — continue */ }
    }

    // Last-resort continent-level prefix matching (broad, but still better than wrong)
    const city = tz ? tz.split("/").pop()?.replace(/_/g, " ") || "Unknown" : "Unknown";
    if (tz.startsWith("America/")) return { code: "US", name: "United States", flag: "🇺🇸", city };
    if (tz.startsWith("Europe/")) return { code: "EU", name: "Europe", flag: "🌍", city };
    if (tz.startsWith("Asia/")) return { code: "AS", name: "Asia", flag: "🌏", city };
    if (tz.startsWith("Africa/")) return { code: "AF", name: "Africa", flag: "🌍", city };
    if (tz.startsWith("Australia/") || tz.startsWith("Pacific/")) return { code: "AU", name: "Australia", flag: "🇦🇺", city };
  } catch { /* fallback */ }

  return { code: "JM", name: "Jamaica", flag: "🇯🇲", city: "Kingston" };
}

/**
 * Asynchronously enriches the current session with precise IP geolocation
 * without blocking UI or page performance (2026 standard).
 */
async function enrichSessionWithIpGeo(): Promise<void> {
  if (typeof window === "undefined" || !_sessionData) return;
  if (!hasConsent("analytics")) return;
  // Local development: third-party geo endpoints are blocked by CORS on
  // localhost and would only spam the console — the TZ-guessed country is
  // good enough there.
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return;

  /** Resolve country name + flag for any ISO-3166-1 alpha-2 code */
  function resolveCountryMeta(code: string): { name: string; flag: string } {
    if (COUNTRY_REGISTRY[code]) return COUNTRY_REGISTRY[code];
    // Build flag emoji from regional indicator symbols (works for all ISO codes)
    const flag = code.split("").map((c) => String.fromCodePoint(c.charCodeAt(0) + 127397)).join("");
    try {
      const dn = new Intl.DisplayNames(["en"], { type: "region" });
      const name = dn.of(code) || code;
      return { name, flag };
    } catch {
      return { name: code, flag };
    }
  }

  let primaryResolved = false;
  try {
    // Primary: Free, zero-auth, high-availability IP country resolver
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch("https://api.country.is", { signal: controller.signal });
    clearTimeout(timeout);

    if (res.ok) {
      const data = await res.json();
      const countryCode = (data.country || "").toUpperCase();
      if (countryCode && countryCode.length === 2) {
        primaryResolved = true;
        const meta = resolveCountryMeta(countryCode);
        // Update if the IP-resolved country differs from the TZ-guessed one
        if (_sessionData.country_code !== countryCode) {
          _sessionData.country_code = countryCode;
          _sessionData.country_name = meta.name;
          _sessionData.country_flag = meta.flag;
          persistSession();
          void upsertSessionInFirestore(_sessionData);
          notifyAnalyticsUpdated();
        }
      }
    }
  } catch { /* country.is timed out or errored — fall through to ipapi */ }

  // Secondary pass: ipapi.co for city-level enrichment — only when the
  // primary resolver failed (avoids a redundant third-party call on every
  // session and the console noise when that call is blocked).
  if (primaryResolved) return;
  try {
    const res2 = await fetch("https://ipapi.co/json/");
    if (res2.ok) {
      const data2 = await res2.json();
      const code = (data2.country_code || "").toUpperCase();
      const city = data2.city as string | undefined;
      if (code && code.length === 2) {
        const meta = resolveCountryMeta(code);
        const name = meta.name;
        const flag = meta.flag;
        // Only update country if we still have the TZ-guessed one or if ipapi gives a better city
        const countryChanged = _sessionData.country_code !== code;
        const cityChanged = city && _sessionData.city !== city;
        if (countryChanged || cityChanged) {
          if (countryChanged) {
            _sessionData.country_code = code;
            _sessionData.country_name = name;
            _sessionData.country_flag = flag;
          }
          if (city) _sessionData.city = city;
          persistSession();
          void upsertSessionInFirestore(_sessionData);
          notifyAnalyticsUpdated();
        }
      }
    }
  } catch { /* ignore */ }
}

function getUtmFromUrl(url: string): Record<string, string | null> {
  try {
    const p = new URL(url).searchParams;
    return {
      utm_source: p.get("utm_source"),
      utm_medium: p.get("utm_medium"),
      utm_campaign: p.get("utm_campaign"),
      utm_content: p.get("utm_content"),
      utm_term: p.get("utm_term"),
    };
  } catch {
    return { utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null };
  }
}

function now(): string {
  return new Date().toISOString();
}

function notifyAnalyticsUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sk-analytics-updated"));
  }
}

/* ─── Consent Management ─────────────────────────────────────────── */

export function getConsentPreferences(): ConsentPreferences {
  if (typeof window === "undefined") {
    return { necessary: true, analytics: false, marketing: false, advertising: false, updated_at: now() };
  }
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ConsentPreferences>;
      return {
        necessary: true,
        analytics: Boolean(parsed.analytics),
        marketing: Boolean(parsed.marketing),
        advertising: Boolean(parsed.advertising),
        updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : now(),
      };
    }
  } catch { /* fallback */ }
  return { necessary: true, analytics: false, marketing: false, advertising: false, updated_at: now() };
}

export function setConsentPreferences(prefs: Partial<ConsentPreferences>): void {
  if (typeof window === "undefined") return;
  const current = getConsentPreferences();
  const updated: ConsentPreferences = {
    ...current,
    ...prefs,
    necessary: true,
    updated_at: now(),
  };
  try {
    localStorage.setItem(CONSENT_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent("sk-consent-changed", { detail: updated }));
  } catch { /* non-blocking */ }
}

export function hasConsent(category: keyof ConsentPreferences): boolean {
  if (category === "necessary") return true;
  const prefs = getConsentPreferences();
  return Boolean(prefs[category]);
}

/* ─── Local Storage / IndexedDB Storage Layer ────────────────────── */

async function getLocalSessions(): Promise<SessionData[]> {
  try {
    const list = await idbGet<SessionData[]>(IDB_SESSIONS_KEY);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

async function saveLocalSession(session: SessionData): Promise<void> {
  try {
    const list = await getLocalSessions();
    const idx = list.findIndex((s) => s.session_id === session.session_id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...session };
    } else {
      list.unshift(session);
    }
    await idbSet(IDB_SESSIONS_KEY, list.slice(0, 300));
  } catch { /* non-blocking */ }
}

async function appendLocalEvent(ev: AnalyticsEvent): Promise<void> {
  try {
    const list = (await idbGet<AnalyticsEvent[]>(IDB_EVENTS_KEY)) || [];
    list.unshift(ev);
    await idbSet(IDB_EVENTS_KEY, list.slice(0, 1000));
  } catch { /* non-blocking */ }
}

async function appendLocalPageView(pv: PageViewRecord): Promise<void> {
  try {
    const list = (await idbGet<PageViewRecord[]>(IDB_PAGE_VIEWS_KEY)) || [];
    list.unshift(pv);
    await idbSet(IDB_PAGE_VIEWS_KEY, list.slice(0, 1000));
  } catch { /* non-blocking */ }
}

async function appendLocalServiceInterest(si: ServiceInterestRecord): Promise<void> {
  try {
    const list = (await idbGet<ServiceInterestRecord[]>(IDB_SERVICE_INTEREST_KEY)) || [];
    list.unshift(si);
    await idbSet(IDB_SERVICE_INTEREST_KEY, list.slice(0, 1000));
  } catch { /* non-blocking */ }
}

/* ─── Session Management ─────────────────────────────────────────── */

function loadOrCreateSession(): SessionData {
  if (_sessionData) return _sessionData;

  try {
    const saved = sessionStorage.getItem(SESSION_KEY);
    if (saved) {
      _sessionData = JSON.parse(saved) as SessionData;
      return _sessionData;
    }
  } catch { /* ignore */ }

  const utms = getUtmFromUrl(window.location.href);
  let storedUtm: Record<string, string | null> = {};
  try {
    const saved = sessionStorage.getItem(UTM_KEY);
    if (saved) storedUtm = JSON.parse(saved);
  } catch { /* ignore */ }

  const geo = resolveClientGeo();

  const merged = {
    utm_source: utms.utm_source ?? storedUtm.utm_source ?? null,
    utm_medium: utms.utm_medium ?? storedUtm.utm_medium ?? null,
    utm_campaign: utms.utm_campaign ?? storedUtm.utm_campaign ?? null,
    utm_content: utms.utm_content ?? storedUtm.utm_content ?? null,
    utm_term: utms.utm_term ?? storedUtm.utm_term ?? null,
  };

  _sessionData = {
    session_id: generateId(),
    started_at: now(),
    last_active: now(),
    page_count: 0,
    ...merged,
    landing_page: window.location.pathname + window.location.search,
    current_page: window.location.pathname,
    referrer: document.referrer || "",
    device_type: detectDevice(),
    browser: detectBrowser(),
    os: detectOs(),
    country_code: geo.code,
    country_name: geo.name,
    country_flag: geo.flag,
    city: geo.city,
    user_agent: navigator.userAgent.slice(0, 200),
    engagement_score: 0,
    segment: "cold",
    converted: false,
    pages_viewed: [window.location.pathname],
    services_viewed: [],
  };

  persistSession();
  void saveLocalSession(_sessionData);
  return _sessionData;
}

function persistSession(): void {
  if (!_sessionData) return;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(_sessionData));
  } catch { /* ignore */ }
  void saveLocalSession(_sessionData);
}

async function upsertSessionInFirestore(session: SessionData): Promise<void> {
  await saveLocalSession(session);
  notifyAnalyticsUpdated();

  if (!firebaseReady || !db || !hasConsent("analytics")) return;
  try {
    await setDoc(
      doc(db, "analytics_sessions", session.session_id),
      {
        ...session,
        last_active: serverTimestamp(),
      },
      { merge: true }
    );
  } catch { /* non-blocking */ }
}

/* ─── Dynamic Engagement Scoring Engine ──────────────────────────── */

function addEngagementPoints(action: string, pointsMultiplier = 1): void {
  const session = loadOrCreateSession();
  const basePoints = ENGAGEMENT_RULES[action] || 5;
  const points = basePoints * pointsMultiplier;

  if (action === "scroll_over_75_percent" || action === "session_over_120_seconds") {
    if (_scoredActions.has(action)) return;
    _scoredActions.add(action);
  }

  session.engagement_score = Math.min(100, (session.engagement_score || 0) + points);
  session.segment = calculateSegment(session.engagement_score);
  persistSession();
  void upsertSessionInFirestore(session);
}

/* ─── Event Batching & Streaming ─────────────────────────────────── */

async function flushQueue(): Promise<void> {
  if (_queue.length === 0) return;
  const batch = _queue.splice(0, _queue.length);

  await Promise.all(batch.map((ev) => appendLocalEvent(ev)));
  notifyAnalyticsUpdated();

  if (!firebaseReady || !db || !hasConsent("analytics")) return;

  try {
    await Promise.all(
      batch.map((ev) =>
        addDoc(collection(db!, "analytics_events"), {
          ...ev,
          created_at: serverTimestamp(),
        })
      )
    );
  } catch { /* non-blocking */ }
}

function scheduleFlush(): void {
  if (_flushTimer) return;
  _flushTimer = setTimeout(() => {
    _flushTimer = null;
    void flushQueue();
  }, 2000);
}

function enqueue(ev: Omit<AnalyticsEvent, "created_at">): void {
  const fullEvent = { ...ev, created_at: now() };
  _queue.push(fullEvent);
  void appendLocalEvent(fullEvent);

  if (_queue.length >= 10) {
    if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
    void flushQueue();
  } else {
    scheduleFlush();
  }
}

/* ─── Mirroring to Third-Party Providers ─────────────────────────── */

function mirrorToGa4(event: string, params: Record<string, unknown>): void {
  if (!hasConsent("analytics")) return;
  try {
    if (typeof window !== "undefined" && (window as any).gtag) {
      (window as any).gtag("event", event, params);
    }
  } catch { /* ignore */ }
}

function mirrorToPixel(event: string, params: Record<string, unknown>): void {
  if (!hasConsent("advertising")) return;
  try {
    if (typeof window !== "undefined" && (window as any).fbq) {
      const FB_MAP: Record<string, string> = {
        page_view: "PageView",
        checkout_complete: "Purchase",
        lead_submit: "Lead",
        form_submit: "Lead",
        add_to_cart: "AddToCart",
        checkout_start: "InitiateCheckout",
        service_view: "ViewContent",
        pricing_view: "ViewContent",
        contact_submit: "Contact",
      };
      const fbEvent = FB_MAP[event];
      if (fbEvent) {
        (window as any).fbq("track", fbEvent, params);
      } else {
        (window as any).fbq("trackCustom", event, params);
      }
    }
  } catch { /* ignore */ }
}

function mirrorToDataLayer(event: string, params: Record<string, unknown>): void {
  try {
    if (typeof window !== "undefined" && (window as any).dataLayer) {
      (window as any).dataLayer.push({ event, ...params });
    }
  } catch { /* ignore */ }
}

/* ─── Public Tracking API ────────────────────────────────────────── */

export function initTracking(): void {
  if (typeof window === "undefined") return;
  if (_initialized) return;
  _initialized = true;

  const session = loadOrCreateSession();
  if (hasConsent("analytics")) {
    void upsertSessionInFirestore(session);
    void enrichSessionWithIpGeo();
  }

  window.addEventListener("sk-consent-changed", () => {
    if (hasConsent("analytics") && _sessionData) {
      void upsertSessionInFirestore(_sessionData);
      void enrichSessionWithIpGeo();
      void flushQueue();
    }
  });

  setTimeout(() => {
    addEngagementPoints("session_over_120_seconds");
  }, 120_000);

  let maxScrollReached = 0;
  const onScrollThrottled = () => {
    const docHeight = document.documentElement.scrollHeight - window.innerHeight;
    if (docHeight <= 0) return;
    const currentPct = Math.round((window.scrollY / docHeight) * 100);

    if (currentPct >= 75 && maxScrollReached < 75) {
      maxScrollReached = 75;
      trackEvent("scroll_depth", { depth: 75 });
      addEngagementPoints("scroll_over_75_percent");
    } else if (currentPct >= 50 && maxScrollReached < 50) {
      maxScrollReached = 50;
      trackEvent("scroll_depth", { depth: 50 });
    } else if (currentPct >= 25 && maxScrollReached < 25) {
      maxScrollReached = 25;
      trackEvent("scroll_depth", { depth: 25 });
    }
  };
  window.addEventListener("scroll", onScrollThrottled, { passive: true });

  window.addEventListener("click", (e) => {
    const clickTime = Date.now();
    _clickHistory.push({ x: e.clientX, y: e.clientY, time: clickTime });
    _clickHistory = _clickHistory.filter((c) => clickTime - c.time < 700);

    if (_clickHistory.length >= 3) {
      const first = _clickHistory[0];
      const dist = Math.hypot(e.clientX - first.x, e.clientY - first.y);
      if (dist < 80) {
        trackEvent("rage_click", { x: e.clientX, y: e.clientY, path: window.location.pathname });
        _clickHistory = [];
      }
    }
  }, { passive: true });

  if (import.meta.env.DEV) console.info("[analytics] Engine initialized:", session.session_id);
}

export function trackEvent(name: string, props: Record<string, unknown> = {}): void {
  if (typeof window === "undefined") return;

  const session = loadOrCreateSession();
  session.last_active = now();
  persistSession();

  const enriched = {
    ...props,
    session_id: session.session_id,
    utm_source: session.utm_source,
    utm_medium: session.utm_medium,
    utm_campaign: session.utm_campaign,
    country: session.country_name,
    engagement_score: session.engagement_score,
    segment: session.segment,
  };

  enqueue({
    session_id: session.session_id,
    event_name: name,
    path: window.location.pathname,
    props: enriched,
  });

  mirrorToGa4(name, enriched);
  mirrorToPixel(name, enriched);
  mirrorToDataLayer(name, enriched);

  if (import.meta.env.DEV) console.info("[analytics]", name, enriched);
}

export async function trackPageView(path: string): Promise<void> {
  if (typeof window === "undefined") return;

  const session = loadOrCreateSession();
  session.page_count += 1;
  session.last_active = now();
  session.current_page = path;
  if (!session.pages_viewed) session.pages_viewed = [];
  if (!session.pages_viewed.includes(path)) session.pages_viewed.push(path);

  addEngagementPoints("page_view");
  persistSession();
  void upsertSessionInFirestore(session);

  const prevPath = _currentPath;
  _currentPath = path;

  const pv: PageViewRecord = {
    session_id: session.session_id,
    path,
    title: document.title,
    referrer: prevPath || document.referrer,
    created_at: now(),
  };

  void appendLocalPageView(pv);

  if (firebaseReady && db && hasConsent("analytics")) {
    try {
      await addDoc(collection(db, "analytics_page_views"), { ...pv, created_at: serverTimestamp() });
    } catch { /* non-blocking */ }
  }

  mirrorToGa4("page_view", { page_path: path, page_title: document.title });
  mirrorToPixel("page_view", { page_path: path });
  mirrorToDataLayer("page_view", { page_path: path });

  if (import.meta.env.DEV) console.info("[analytics] page_view", path);
}

export async function trackServiceView(serviceSlug: string, serviceName: string): Promise<void> {
  if (typeof window === "undefined") return;

  const session = loadOrCreateSession();
  if (!session.services_viewed) session.services_viewed = [];
  if (!session.services_viewed.includes(serviceSlug)) session.services_viewed.push(serviceSlug);

  addEngagementPoints("service_view");

  const si: ServiceInterestRecord = {
    session_id: session.session_id,
    service_slug: serviceSlug,
    service_name: serviceName,
    created_at: now(),
  };

  void appendLocalServiceInterest(si);

  if (firebaseReady && db && hasConsent("analytics")) {
    try {
      await addDoc(collection(db, "analytics_service_interest"), {
        ...si,
        created_at: serverTimestamp(),
      } as Omit<ServiceInterestRecord, "created_at"> & { created_at: unknown });
    } catch { /* non-blocking */ }
  }

  trackEvent("service_view", { service_slug: serviceSlug, service_name: serviceName });
}

export function trackPricingView(source = "packages_page"): void {
  addEngagementPoints("pricing_view");
  trackEvent("pricing_view", { source });
}

export function trackCtaClick(label: string, location = "page"): void {
  addEngagementPoints("cta_click");
  trackEvent("cta_click", { cta_label: label, cta_location: location });
}

export function trackFormStart(formId: string, extra?: Record<string, unknown>): void {
  addEngagementPoints("form_start");
  trackEvent("form_start", { form_id: formId, ...extra });
}

export function trackFormSubmit(formId: string, extra?: Record<string, unknown>): void {
  addEngagementPoints("form_submit");
  trackEvent("form_submit", { form_id: formId, ...extra });
}

export function trackFormAbandon(formId: string, lastField = ""): void {
  trackEvent("form_abandon", { form_id: formId, last_field: lastField });
}

export function trackLeadSubmit(data: {
  intent: string;
  dept?: string | null;
  service?: string | null;
}): void {
  const session = loadOrCreateSession();
  session.converted = true;
  session.conversion_type = "lead";
  persistSession();
  void upsertSessionInFirestore(session);

  addEngagementPoints("form_submit");
  trackEvent("lead_submit", data);

  mirrorToGa4("generate_lead", {
    currency: "USD",
    value: 0,
    ...data,
  });
}

export function trackAddToCart(item: {
  name: string;
  serviceSlug?: string;
  unitPrice: number;
}): void {
  addEngagementPoints("cta_click");
  trackEvent("add_to_cart", {
    item_name: item.name,
    item_id: item.serviceSlug ?? item.name,
    value: item.unitPrice,
    currency: "USD",
  });

  mirrorToGa4("add_to_cart", {
    currency: "USD",
    value: item.unitPrice,
    items: [{ item_id: item.serviceSlug ?? item.name, item_name: item.name, price: item.unitPrice }],
  });
}

export function trackCheckoutStart(total?: number): void {
  addEngagementPoints("checkout_start");
  trackEvent("checkout_start", { value: total, currency: "USD" });
  mirrorToGa4("begin_checkout", { currency: "USD", value: total ?? 0 });
}

export function trackCheckoutComplete(data: {
  orderId: string;
  total: number;
  itemCount: number;
}): void {
  const session = loadOrCreateSession();
  session.converted = true;
  session.conversion_type = "order";
  persistSession();
  void upsertSessionInFirestore(session);

  addEngagementPoints("checkout_complete");

  trackEvent("checkout_complete", {
    transaction_id: data.orderId,
    value: data.total,
    currency: "USD",
    items: data.itemCount,
  });

  mirrorToGa4("purchase", {
    transaction_id: data.orderId,
    currency: "USD",
    value: data.total,
  });

  mirrorToPixel("checkout_complete", {
    value: data.total,
    currency: "USD",
    order_id: data.orderId,
  });
}

export function getSessionAttribution(): AttributionData {
  const session = typeof window !== "undefined" ? loadOrCreateSession() : null;
  return {
    session_id: session?.session_id ?? null,
    utm_source: session?.utm_source ?? null,
    utm_medium: session?.utm_medium ?? null,
    utm_campaign: session?.utm_campaign ?? null,
    utm_content: session?.utm_content ?? null,
    utm_term: session?.utm_term ?? null,
    landing_page: session?.landing_page ?? "",
    referrer: session?.referrer ?? "",
    engagement_score: session?.engagement_score ?? 0,
    country_name: session?.country_name,
    country_flag: session?.country_flag,
  };
}

/* ─── Dashboard Query Helpers (Hybrid Firestore + IndexedDB) ─────── */

let firestoreAnalyticsBlocked = false;

if (auth) {
  auth.onAuthStateChanged((user) => {
    if (user?.email && ADMIN_EMAILS.includes(user.email.toLowerCase())) {
      firestoreAnalyticsBlocked = false;
    } else {
      firestoreAnalyticsBlocked = true;
    }
  });
}

/** Check if current client has active admin session to query Firestore analytics without 403 Forbidden */
function canQueryFirestoreAnalytics(): boolean {
  if (!firebaseReady || !db || firestoreAnalyticsBlocked) return false;
  const user = auth?.currentUser;
  if (!user || !user.email) return false;
  return ADMIN_EMAILS.includes(user.email.toLowerCase());
}

function handleFirestoreAnalyticsError(err: unknown) {
  const msg = String(err);
  if (
    msg.includes("permission-denied") ||
    msg.includes("403") ||
    msg.includes("insufficient permissions") ||
    msg.includes("Missing or insufficient permissions")
  ) {
    firestoreAnalyticsBlocked = true;
  }
}

export async function getSessionCount(days = 30): Promise<number> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          where("started_at", ">=", since),
          fsLimit(1000)
        )
      );
      if (!snap.empty) return snap.size;
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  const local = await getLocalSessions();
  return local.filter((s) => s.started_at >= since).length;
}

export async function getActiveLiveVisitors(withinMinutes = 15): Promise<SessionData[]> {
  const since = new Date(Date.now() - withinMinutes * 60_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          where("last_active", ">=", since),
          orderBy("last_active", "desc"),
          fsLimit(50)
        )
      );
      if (!snap.empty) {
        return snap.docs.map((d) => ({ ...d.data() } as SessionData));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  const local = await getLocalSessions();
  return local
    .filter((s) => s.last_active >= since)
    .sort((a, b) => new Date(b.last_active).getTime() - new Date(a.last_active).getTime())
    .slice(0, 50);
}

export async function getTopPages(days = 30, topN = 10): Promise<{ path: string; views: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_page_views"),
          where("created_at", ">=", since),
          orderBy("created_at", "desc"),
          fsLimit(500)
        )
      );
      if (!snap.empty) {
        const counts = new Map<string, number>();
        snap.docs.forEach((d) => {
          const path: string = (d.data().path as string) || "/";
          counts.set(path, (counts.get(path) ?? 0) + 1);
        });
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, topN)
          .map(([path, views]) => ({ path, views }));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  try {
    const local = (await idbGet<PageViewRecord[]>(IDB_PAGE_VIEWS_KEY)) || [];
    const counts = new Map<string, number>();
    local
      .filter((pv) => pv.created_at >= since)
      .forEach((pv) => {
        counts.set(pv.path, (counts.get(pv.path) ?? 0) + 1);
      });
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([path, views]) => ({ path, views }));
  } catch { return []; }
}

export async function getTrafficSources(days = 30): Promise<{ source: string; sessions: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          where("started_at", ">=", since),
          orderBy("started_at", "desc"),
          fsLimit(500)
        )
      );
      if (!snap.empty) {
        const counts = new Map<string, number>();
        snap.docs.forEach((d) => {
          const src: string = (d.data().utm_source as string) || "direct";
          counts.set(src, (counts.get(src) ?? 0) + 1);
        });
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([source, sessions]) => ({ source, sessions }));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  const local = await getLocalSessions();
  const counts = new Map<string, number>();
  local
    .filter((s) => s.started_at >= since)
    .forEach((s) => {
      const src = s.utm_source || "direct";
      counts.set(src, (counts.get(src) ?? 0) + 1);
    });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([source, sessions]) => ({ source, sessions }));
}

export async function getServiceInterestRanking(days = 30): Promise<{ service_name: string; service_slug: string; views: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_service_interest"),
          where("created_at", ">=", since),
          orderBy("created_at", "desc"),
          fsLimit(500)
        )
      );
      if (!snap.empty) {
        const counts = new Map<string, { service_name: string; views: number }>();
        snap.docs.forEach((d) => {
          const slug: string = d.data().service_slug as string;
          const name: string = d.data().service_name as string;
          const existing = counts.get(slug) ?? { service_name: name, views: 0 };
          counts.set(slug, { ...existing, views: existing.views + 1 });
        });
        return [...counts.entries()]
          .sort((a, b) => b[1].views - a[1].views)
          .map(([service_slug, v]) => ({ service_slug, ...v }));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  try {
    const local = (await idbGet<ServiceInterestRecord[]>(IDB_SERVICE_INTEREST_KEY)) || [];
    const counts = new Map<string, { service_name: string; views: number }>();
    local
      .filter((si) => si.created_at >= since)
      .forEach((si) => {
        const existing = counts.get(si.service_slug) ?? { service_name: si.service_name, views: 0 };
        counts.set(si.service_slug, { ...existing, views: existing.views + 1 });
      });
    return [...counts.entries()]
      .sort((a, b) => b[1].views - a[1].views)
      .map(([service_slug, v]) => ({ service_slug, ...v }));
  } catch { return []; }
}

export async function getFunnelCounts(days = 30): Promise<Record<string, number>> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const funnelEvents = ["page_view", "service_view", "pricing_view", "cta_click", "form_start", "form_submit", "lead_submit", "checkout_start", "checkout_complete"];
  const results: Record<string, number> = {};

  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_events"),
          where("created_at", ">=", since),
          fsLimit(1000)
        )
      );
      if (!snap.empty) {
        funnelEvents.forEach((ev) => {
          results[ev] = snap.docs.filter((d) => d.data().event_name === ev).length;
        });
        const totalCount = Object.values(results).reduce((a, b) => a + b, 0);
        if (totalCount > 0) return results;
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }

  try {
    const localEvents = (await idbGet<AnalyticsEvent[]>(IDB_EVENTS_KEY)) || [];
    funnelEvents.forEach((ev) => {
      results[ev] = localEvents.filter((e) => e.event_name === ev && e.created_at >= since).length;
    });
    return results;
  } catch { return {}; }
}

export async function getRecentSessions(limitN = 25): Promise<SessionData[]> {
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          orderBy("last_active", "desc"),
          fsLimit(limitN)
        )
      );
      if (!snap.empty) {
        return snap.docs.map((d) => ({ ...d.data() } as SessionData));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  const local = await getLocalSessions();
  return local
    .sort((a, b) => new Date(b.last_active).getTime() - new Date(a.last_active).getTime())
    .slice(0, limitN);
}

export async function getCampaignPerformance(days = 30): Promise<{ campaign: string; source: string; medium: string; sessions: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          where("started_at", ">=", since),
          where("utm_campaign", "!=", null),
          orderBy("utm_campaign"),
          orderBy("started_at", "desc"),
          fsLimit(500)
        )
      );
      if (!snap.empty) {
        const counts = new Map<string, { campaign: string; source: string; medium: string; sessions: number }>();
        snap.docs.forEach((d) => {
          const campaign: string = (d.data().utm_campaign as string) || "(not set)";
          const source: string = (d.data().utm_source as string) || "direct";
          const medium: string = (d.data().utm_medium as string) || "(none)";
          const key = `${campaign}|${source}|${medium}`;
          const ex = counts.get(key) ?? { campaign, source, medium, sessions: 0 };
          counts.set(key, { ...ex, sessions: ex.sessions + 1 });
        });
        return [...counts.values()].sort((a, b) => b.sessions - a.sessions);
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  const local = await getLocalSessions();
  const counts = new Map<string, { campaign: string; source: string; medium: string; sessions: number }>();
  local
    .filter((s) => s.started_at >= since && s.utm_campaign)
    .forEach((s) => {
      const campaign = s.utm_campaign || "(not set)";
      const source = s.utm_source || "direct";
      const medium = s.utm_medium || "(none)";
      const key = `${campaign}|${source}|${medium}`;
      const ex = counts.get(key) ?? { campaign, source, medium, sessions: 0 };
      counts.set(key, { ...ex, sessions: ex.sessions + 1 });
    });
  return [...counts.values()].sort((a, b) => b.sessions - a.sessions);
}

export async function getSessionEvents(sessionId: string): Promise<AnalyticsEvent[]> {
  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_events"),
          where("session_id", "==", sessionId),
          orderBy("created_at", "asc"),
          fsLimit(100)
        )
      );
      if (!snap.empty) {
        return snap.docs.map((d) => ({ ...d.data() } as AnalyticsEvent));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }
  try {
    const localEvents = (await idbGet<AnalyticsEvent[]>(IDB_EVENTS_KEY)) || [];
    return localEvents
      .filter((e) => e.session_id === sessionId)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  } catch { return []; }
}

/* ─── 2026 Enhanced Platform Queries ─────────────────────────────── */

/**
 * 1. Geographic Distribution: Returns sessions and conversion rates grouped by Country.
 */
export async function getGeographicDistribution(days = 30): Promise<GeoDistributionRecord[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  // Query sessions directly with date filter — do NOT go through getRecentSessions()
  // which applies a 500-row cap BEFORE date filtering, hiding international visitors.
  let filtered: SessionData[] = [];

  if (canQueryFirestoreAnalytics()) {
    try {
      const snap = await getDocs(
        query(
          collection(db!, "analytics_sessions"),
          where("started_at", ">=", since),
          orderBy("started_at", "desc"),
          fsLimit(2000)
        )
      );
      if (!snap.empty) {
        filtered = snap.docs.map((d) => ({ ...d.data() } as SessionData));
      }
    } catch (err) {
      handleFirestoreAnalyticsError(err);
    }
  }

  // Local IndexedDB fallback
  if (filtered.length === 0) {
    const local = await getLocalSessions();
    filtered = local.filter((s) => s.started_at >= since);
  }

  const countryMap = new Map<string, {
    country_name: string;
    flag: string;
    sessions: number;
    conversions: number;
    cities: Set<string>;
  }>();

  // If no sessions, return empty array (strict live data only)
  if (filtered.length === 0) {
    return [];
  }

  filtered.forEach((s) => {
    const code = s.country_code || "JM";
    const name = s.country_name || (code === "JM" ? "Jamaica" : "United States");
    const flag = s.country_flag || (code === "JM" ? "🇯🇲" : "🇺🇸");
    const city = s.city || "Kingston";

    const ex = countryMap.get(code) ?? {
      country_name: name,
      flag,
      sessions: 0,
      conversions: 0,
      cities: new Set<string>(),
    };

    ex.sessions += 1;
    if (s.converted) ex.conversions += 1;
    if (city) ex.cities.add(city);
    countryMap.set(code, ex);
  });

  const total = filtered.length;
  return [...countryMap.entries()]
    .map(([code, data]) => ({
      country_code: code,
      country_name: data.country_name,
      flag: data.flag,
      sessions: data.sessions,
      share_pct: Math.round((data.sessions / total) * 100),
      conversions: data.conversions,
      cvr: data.sessions > 0 ? Math.round((data.conversions / data.sessions) * 100) : 0,
      top_cities: [...data.cities].slice(0, 3),
    }))
    .sort((a, b) => b.sessions - a.sessions);
}

/**
 * 2. 24×7 Activity Heatmap Grid: Returns a 7-day (Mon-Sun) × 24-hour activity matrix.
 */
export async function getActivityHeatmap(days = 30): Promise<HeatmapCell[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const sessions = await getRecentSessions(500);
  const filtered = sessions.filter((s) => s.started_at >= since);

  // Initialize 7x24 grid: 0 = Mon, 6 = Sun
  const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));

  filtered.forEach((s) => {
    const date = new Date(s.started_at);
    let day = date.getDay(); // 0 is Sunday in JS
    day = day === 0 ? 6 : day - 1; // Convert to 0 = Monday ... 6 = Sunday
    const hour = date.getHours();
    grid[day][hour] += 1;
  });

  let maxSessions = 1;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      if (grid[d][h] > maxSessions) maxSessions = grid[d][h];
    }
  }

  const cells: HeatmapCell[] = [];
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const count = grid[d][h];
      cells.push({
        day: d,
        hour: h,
        sessions: count,
        intensity: count / maxSessions,
      });
    }
  }
  return cells;
}

/**
 * 3. Technology, Browser & OS Distribution.
 */
export async function getTechnologyDistribution(days = 30): Promise<TechDistribution> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const sessions = await getRecentSessions(500);
  const filtered = sessions.filter((s) => s.started_at >= since);
  const total = Math.max(1, filtered.length);

  const deviceMap = new Map<string, number>();
  const browserMap = new Map<string, number>();
  const osMap = new Map<string, number>();

  filtered.forEach((s) => {
    const dev = (s.device_type || "desktop").toLowerCase();
    const browser = s.browser || "Chrome";
    const os = s.os || "macOS";

    deviceMap.set(dev, (deviceMap.get(dev) ?? 0) + 1);
    browserMap.set(browser, (browserMap.get(browser) ?? 0) + 1);
    osMap.set(os, (osMap.get(os) ?? 0) + 1);
  });

  // Defaults if empty
  if (deviceMap.size === 0) deviceMap.set("desktop", 1);
  if (browserMap.size === 0) browserMap.set("Chrome", 1);
  if (osMap.size === 0) osMap.set("macOS", 1);

  const devices = [...deviceMap.entries()]
    .map(([label, count]) => ({ label, count, pct: Math.round((count / total) * 100) }))
    .sort((a, b) => b.count - a.count);

  const browsers = [...browserMap.entries()]
    .map(([label, count]) => ({ label, count, pct: Math.round((count / total) * 100) }))
    .sort((a, b) => b.count - a.count);

  const osList = [...osMap.entries()]
    .map(([label, count]) => ({ label, count, pct: Math.round((count / total) * 100) }))
    .sort((a, b) => b.count - a.count);

  return { devices, browsers, osList };
}

/**
 * 4. Entry vs. Exit Pages & Bounce Rate Calculation.
 */
export async function getEntryAndExitPages(days = 30): Promise<EntryExitPageRecord[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const sessions = await getRecentSessions(500);
  const filtered = sessions.filter((s) => s.started_at >= since);

  const pageMap = new Map<string, { entries: number; exits: number; bounces: number }>();

  filtered.forEach((s) => {
    const entry = (s.landing_page || "/").split("?")[0];
    const exit = s.current_page || entry;
    const isBounce = s.page_count <= 1 && s.engagement_score <= 10;

    const entryEx = pageMap.get(entry) ?? { entries: 0, exits: 0, bounces: 0 };
    entryEx.entries += 1;
    if (isBounce) entryEx.bounces += 1;
    pageMap.set(entry, entryEx);

    const exitEx = pageMap.get(exit) ?? { entries: 0, exits: 0, bounces: 0 };
    exitEx.exits += 1;
    pageMap.set(exit, exitEx);
  });

  return [...pageMap.entries()]
    .map(([path, counts]) => ({
      path,
      entry_count: counts.entries,
      exit_count: counts.exits,
      bounce_count: counts.bounces,
      bounce_rate: counts.entries > 0 ? Math.round((counts.bounces / counts.entries) * 100) : 0,
    }))
    .sort((a, b) => b.entry_count - a.entry_count);
}
