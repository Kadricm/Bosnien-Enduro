// Datenspeicher: Supabase (Produktion) oder JSON-Datei (lokal / Demo) – siehe "Speicher" unten.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { departures as seedDepartures, type Departure } from '../data/seed';
import type { Quote } from './pricing';
import type { BookingLoad } from './availability';
import type { Lang } from '../i18n';

export interface Participant {
  firstName: string;
  lastName: string;
  birthDate: string;
  bike: 'own' | 'rental';
  bikeModel: string | null;
  gear: boolean;
  gearSize: string | null;
  level: 'einsteiger' | 'fortgeschritten' | 'profi';
}

export interface Contact {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  country: string;
  city: string;
  zip: string;
  street: string;
}

export type BookingStatus = 'pending_payment' | 'confirmed' | 'cancelled' | 'expired';

export interface Booking {
  ref: string;
  token: string;
  departureCode: string;
  tourId: 5 | 8;
  status: BookingStatus;
  contact: Contact;
  participants: Participant[];
  singleRooms: number;
  transfer: { airport: string | null; arrival: boolean; departure: boolean };
  notes: string;
  source: string;
  quote: Quote;
  paymentMethod: 'card' | 'bank' | 'manual';
  locale: Lang;
  paymentStatus: 'unpaid' | 'paid' | 'refunded';
  paymentProviderRef: string | null;
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  confirmedAt: string | null;
  needsAttention: string | null;
  log: { at: string; msg: string }[];
}

export interface WaitlistEntry {
  departureCode: string;
  name: string;
  email: string;
  persons: number;
  createdAt: string;
}

interface DB {
  departures: Departure[];
  bookings: Booking[];
  waitlist: WaitlistEntry[];
  seq: Record<string, number>;
  processedPayments: string[];
  /** Cijene koje je admin promijenio (prazno = vrijednosti iz seed.ts). */
  prices?: PriceOverrides;
  /** Podaci za uplatu akontacije, upisani u adminu (prazno = BANK_* iz ENV). */
  bank?: BankAccount & { updatedAt: string };
}

export interface BankAccount {
  holder: string;
  name: string;
  iban: string;
  swift: string;
}

export interface PriceOverrides {
  tours?: Record<string, { own: number; rental: number }>;
  singleRoomPerNight?: number;
  gearPerDay?: number;
  transferPerPersonPerLeg?: number;
  depositAmount?: number;
  updatedAt?: string;
}

const DIR = process.env.VERCEL ? '/tmp' : path.join(process.cwd(), 'data');
const FILE = path.join(DIR, 'db.json');

function demoBooking(code: string, persons: number, rental: number, ref: string): Booking {
  const now = new Date().toISOString();
  return {
    ref,
    token: crypto.randomBytes(12).toString('hex'),
    departureCode: code,
    tourId: 8,
    status: 'confirmed',
    contact: { firstName: 'Demo', lastName: 'Gruppe', email: 'demo@example.com', phone: '', country: 'AT', city: 'Salzburg', zip: '5020', street: '' },
    participants: Array.from({ length: persons }, (_, i) => ({
      firstName: 'Fahrer',
      lastName: String(i + 1),
      birthDate: '1985-01-01',
      bike: i < rental ? 'rental' : 'own',
      bikeModel: i < rental ? 'KTM 350 EXC-F' : null,
      gear: false,
      gearSize: null,
      level: 'fortgeschritten',
    })),
    singleRooms: 0,
    transfer: { airport: null, arrival: false, departure: false },
    notes: 'Demo-Buchung',
    source: 'demo',
    quote: { lines: [], total: 0, deposit: 0, balance: 0 },
    paymentMethod: 'bank',
    locale: 'de',
    paymentStatus: 'paid',
    paymentProviderRef: null,
    paidAt: now,
    expiresAt: null,
    createdAt: now,
    confirmedAt: now,
    needsAttention: null,
    log: [{ at: now, msg: 'Demo-Daten' }],
  };
}

function seed(withDemo: boolean): DB {
  const deps = structuredClone(seedDepartures);
  // 715 überlappt mit anderen Terminen → weniger Leihmotorräder frei (Demo für Badge).
  if (withDemo) deps.find((d) => d.code === '715')!.capacityRentalBikes = 14;
  return {
    departures: deps,
    bookings: withDemo ? [demoBooking('708', 17, 4, 'BE-2027-DEMO1'), demoBooking('715', 12, 12, 'BE-2027-DEMO2')] : [],
    waitlist: [],
    seq: {},
    processedPayments: [],
  };
}

// ── Speicher ──────────────────────────────────────────────────────────────
// Supabase (wenn SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY gesetzt): der ganze Zustand liegt als ein
// JSON-Dokument in public.app_state (supabase/migrations/0001_app_state.sql), mit Versionsnummer.
// Jede Änderung wird nur geschrieben, wenn die Version noch dieselbe ist (compare-and-swap);
// sonst wird sie mit frischen Daten wiederholt. So kann niemand dieselben Plätze doppelt buchen,
// auch nicht über mehrere Vercel-Instanzen hinweg.
// Ohne Supabase: JSON-Datei (lokal data/db.json, auf Vercel /tmp – nur Demo, nicht dauerhaft).
const env = (k: string) => process.env[k] ?? import.meta.env?.[k] ?? '';
const sbUrl = () => env('SUPABASE_URL').replace(/\/$/, '');
const sbKey = () => env('SUPABASE_SERVICE_ROLE_KEY');
export const usingSupabase = () => !!(sbUrl() && sbKey());

async function sb(path: string, init: RequestInit = {}) {
  const res = await fetch(`${sbUrl()}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: sbKey(), Authorization: `Bearer ${sbKey()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const text = await res.text(); // return=minimal → leerer Body
  return text ? JSON.parse(text) : null;
}

async function sbLoad(): Promise<{ db: DB; version: number }> {
  const rows = (await sb('app_state?id=eq.1&select=data,version')) as { data: DB; version: number }[];
  if (rows.length) return { db: rows[0].data, version: rows[0].version };
  // Erster Start: Termine aus seed.ts (Demo-Buchungen nur mit DEMO_BOOKINGS=1). ignore-duplicates, falls zwei Instanzen gleichzeitig starten.
  await sb('app_state', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ id: 1, data: seed(env('DEMO_BOOKINGS') === '1'), version: 1 }) });
  return sbLoad();
}

/** true = geschrieben, false = jemand anderes war schneller (Version geändert). */
async function sbSave(db: DB, version: number): Promise<boolean> {
  const rows = (await sb(`app_state?id=eq.1&version=eq.${version}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ data: db, version: version + 1, updated_at: new Date().toISOString() }),
  })) as unknown[];
  return rows.length === 1;
}

function fileLoad(): DB {
  if (!fs.existsSync(FILE)) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(seed(true), null, 2));
  }
  return JSON.parse(fs.readFileSync(FILE, 'utf8')) as DB;
}

function fileSave(db: DB) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

// Kurzer Lese-Cache pro Instanz für öffentliche Seiten (eine Seite liest mehrmals: Preise, Termine, Saison …).
// Höchstens READ_TTL_MS alt; Buchungen/Admin lesen mit { fresh: true }. tx() liest immer frisch.
// gen verhindert, dass ein langsamer Lesezugriff den Cache nach einem tx() mit altem Stand überschreibt.
const READ_TTL_MS = Number(env('DB_READ_CACHE_MS') || 1000);
let cache: { at: number; db: DB } | null = null;
let gen = 0;

/**
 * Liest den Zustand, führt fn aus und speichert. fn muss synchron sein und darf nur db ändern
 * (keine Mails o. Ä.), denn bei einem Konflikt läuft fn mit frischen Daten noch einmal.
 */
export async function tx<T>(fn: (db: DB) => T): Promise<T> {
  cache = null;
  gen++;
  if (!usingSupabase()) {
    // Synchron von load bis save → innerhalb eines Prozesses atomar.
    const db = fileLoad();
    expireHolds(db);
    const result = fn(db);
    fileSave(db);
    return result;
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    const { db, version } = await sbLoad();
    expireHolds(db);
    const result = fn(db);
    if (await sbSave(db, version)) {
      gen++;
      cache = null;
      return result;
    }
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
  }
  throw new Error('Datenbank ist gerade ausgelastet – bitte erneut versuchen.');
}

export async function read<T>(fn: (db: DB) => T, opts: { fresh?: boolean } = {}): Promise<T> {
  if (!usingSupabase()) {
    const db = fileLoad();
    expireHolds(db);
    return fn(db);
  }
  let snapshot: DB;
  if (!opts.fresh && cache && Date.now() - cache.at <= READ_TTL_MS) snapshot = cache.db;
  else {
    const g = gen;
    snapshot = (await sbLoad()).db;
    if (g === gen) cache = { at: Date.now(), db: snapshot };
  }
  const db = structuredClone(snapshot);
  expireHolds(db);
  return fn(db);
}

function expireHolds(db: DB) {
  const now = new Date();
  for (const b of db.bookings) {
    if (b.status === 'pending_payment' && b.expiresAt && new Date(b.expiresAt) <= now) {
      b.status = 'expired';
      b.log.push({ at: now.toISOString(), msg: 'Reservierung abgelaufen (keine Zahlung)' });
    }
  }
}

export function loads(db: DB): BookingLoad[] {
  return db.bookings.map((b) => ({
    departureCode: b.departureCode,
    status: b.status,
    expiresAt: b.expiresAt,
    persons: b.participants.length,
    rentalBikes: b.participants.filter((p) => p.bike === 'rental').length,
  }));
}

export function nextRef(db: DB, year: string): string {
  db.seq[year] = (db.seq[year] ?? 0) + 1;
  return `BE-${year}-${String(db.seq[year]).padStart(4, '0')}`;
}

export function findBooking(db: DB, ref: string, token?: string): Booking | undefined {
  const b = db.bookings.find((x) => x.ref === ref);
  if (!b) return undefined;
  if (token !== undefined && !safeEqual(b.token, token)) return undefined;
  return b;
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
