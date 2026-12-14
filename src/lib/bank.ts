// Podaci za bankovnu uplatu akontacije: upisuje ih admin (spremljeno u bazi), inače BANK_* iz ENV.
import { bankDetails } from './config';
import { read, tx, type BankAccount } from './db';

const PLACEHOLDER_IBAN = 'BA39 0000 0000 0000 0000';

/** IBAN u grupama po 4 znaka, kako ga ljudi prepisuju. */
export const formatIban = (iban: string) => iban.replace(/\s+/g, '').toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');

export async function getBank(fresh = false): Promise<BankAccount & { configured: boolean; updatedAt: string | null }> {
  const fromDb = await read((db) => db.bank, { fresh });
  if (fromDb) return { ...fromDb, iban: formatIban(fromDb.iban), configured: true };
  const env = bankDetails();
  return { ...env, configured: env.iban !== PLACEHOLDER_IBAN, updatedAt: null };
}

/** ISO 13616 provjera (mod 97) – hvata tipfelere u IBAN-u prije nego ga vide gosti. */
export function validIban(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of moved) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

export async function saveBank(get: (k: string) => unknown): Promise<'ok' | 'bank_invalid'> {
  const val = (k: string, max: number) => String(get(k) ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  const holder = val('holder', 120);
  const name = val('bankName', 120);
  const iban = val('iban', 50).replace(/\s+/g, '').toUpperCase();
  const swift = val('swift', 20).replace(/\s+/g, '').toUpperCase();
  if (!holder || !name || !validIban(iban) || !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(swift)) return 'bank_invalid';
  await tx((db) => {
    db.bank = { holder, name, iban, swift, updatedAt: new Date().toISOString() };
  });
  return 'ok';
}
