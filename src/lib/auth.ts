// Admin-Login: Passwort aus ENV, signiertes httpOnly-Cookie (SameSite=Strict, Secure in Produktion).
// shortcut: Für Produktion mit mehreren Nutzern auf Supabase Auth (Magic Link) umstellen.
import crypto from 'node:crypto';
import type { AstroCookies } from 'astro';
import { safeEqual } from './db';

const env = (k: string) => process.env[k] ?? import.meta.env[k] ?? '';
const COOKIE = 'be_admin';
const SESSION_MS = 7 * 86_400_000;

/** In Produktion ohne SESSION_SECRET / ADMIN_PASSWORD ist der Login gesperrt (fail closed). */
const secret = () => env('SESSION_SECRET') || (import.meta.env.DEV ? 'dev-secret-nur-lokal' : '');
const password = () => env('ADMIN_PASSWORD') || (import.meta.env.DEV ? 'demo' : '');

// Passwort-Fingerprint in der Signatur: Passwort ändern = alle Sitzungen abgemeldet.
function sign(value: string) {
  const pwTag = crypto.createHash('sha256').update(password()).digest('hex').slice(0, 16);
  return crypto.createHmac('sha256', secret()).update(`${value}.${pwTag}`).digest('hex');
}

// Brute-Force-Schutz: max. 5 Fehlversuche pro IP in 15 Minuten.
// shortcut: Speicher pro Server-Instanz; mit Supabase/Redis instanzübergreifend machen.
const WINDOW_MS = 15 * 60_000;
const MAX_FAILS = 5;
const fails = new Map<string, { n: number; until: number }>();

export function loginLocked(ip: string): boolean {
  const f = fails.get(ip);
  return !!f && f.n >= MAX_FAILS && f.until > Date.now();
}

export async function login(cookies: AstroCookies, pw: string, ip: string): Promise<'ok' | 'wrong' | 'locked'> {
  if (loginLocked(ip)) return 'locked';
  const expected = password();
  if (!expected || !secret() || !safeEqual(pw, expected)) {
    const f = fails.get(ip);
    const n = f && f.until > Date.now() ? f.n + 1 : 1;
    fails.set(ip, { n, until: Date.now() + WINDOW_MS });
    if (fails.size > 5000) fails.clear();
    await new Promise((r) => setTimeout(r, 600)); // bremst automatisiertes Raten
    return n >= MAX_FAILS ? 'locked' : 'wrong';
  }
  fails.delete(ip);
  const exp = String(Date.now() + SESSION_MS);
  cookies.set(COOKIE, `${exp}.${sign(exp)}`, { path: '/', httpOnly: true, sameSite: 'strict', secure: !import.meta.env.DEV, maxAge: SESSION_MS / 1000 });
  return 'ok';
}

export function logout(cookies: AstroCookies) {
  cookies.delete(COOKIE, { path: '/' });
}

export function isAdmin(cookies: AstroCookies): boolean {
  if (!secret() || !password()) return false;
  const v = cookies.get(COOKIE)?.value ?? '';
  const [exp, sig] = v.split('.');
  return !!exp && !!sig && safeEqual(sig, sign(exp)) && Number(exp) > Date.now();
}

// Rückmeldung nach einer Admin-Aktion: kurzlebiges Cookie statt ?msg= in der URL,
// damit niemand über einen präparierten Link eigenen Text im Admin anzeigen kann.
const FLASH = 'be_flash';
export function setFlash(cookies: AstroCookies, msg: string) {
  cookies.set(FLASH, msg.slice(0, 300), { path: '/admin', httpOnly: true, sameSite: 'strict', secure: !import.meta.env.DEV, maxAge: 60 });
}
export function takeFlash(cookies: AstroCookies): string {
  const v = cookies.get(FLASH)?.value ?? '';
  if (v) cookies.delete(FLASH, { path: '/admin' });
  return v;
}
