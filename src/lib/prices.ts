// Aktuelne cijene: početne vrijednosti iz seed.ts + izmjene iz admina (spremljene u bazi).
// Već napravljene rezervacije čuvaju svoj obračun (booking.quote), pa ih promjena cijena ne mijenja.
import { settings as seedSettings, tours as seedTours, type Settings, type Tour } from '../data/seed';
import { read, tx, type PriceOverrides } from './db';

export interface Pricing {
  tours: Tour[];
  settings: Settings;
  updatedAt: string | null;
}

export function applyOverrides(p: PriceOverrides | undefined): Pricing {
  const o = p ?? {};
  return {
    tours: seedTours.map((t) => ({
      ...t,
      priceOwnBike: o.tours?.[t.id]?.own ?? t.priceOwnBike,
      priceRentalBike: o.tours?.[t.id]?.rental ?? t.priceRentalBike,
    })),
    settings: {
      ...seedSettings,
      singleRoomPerNight: o.singleRoomPerNight ?? seedSettings.singleRoomPerNight,
      gearPerDay: o.gearPerDay ?? seedSettings.gearPerDay,
      transferPerPersonPerLeg: o.transferPerPersonPerLeg ?? seedSettings.transferPerPersonPerLeg,
      depositAmount: o.depositAmount ?? seedSettings.depositAmount,
    },
    updatedAt: o.updatedAt ?? null,
  };
}

export const getPricing = (fresh = false): Promise<Pricing> => read((db) => applyOverrides(db.prices), { fresh });

/** Cijeli euro, 0–20.000. Vraća null ako vrijednost nije ispravna. */
const euro = (v: unknown): number | null => {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!/^\d{1,5}(\.0+)?$/.test(s)) return null;
  const n = Number(s);
  return n >= 0 && n <= 20_000 ? n : null;
};

export async function savePricing(get: (k: string) => unknown): Promise<'ok' | 'price_invalid'> {
  const next: PriceOverrides = { tours: {} };
  for (const t of seedTours) {
    const own = euro(get(`t${t.id}_own`));
    const rental = euro(get(`t${t.id}_rental`));
    if (own === null || rental === null || own === 0 || rental === 0) return 'price_invalid';
    next.tours![t.id] = { own, rental };
  }
  for (const k of ['singleRoomPerNight', 'gearPerDay', 'transferPerPersonPerLeg', 'depositAmount'] as const) {
    const v = euro(get(k));
    if (v === null) return 'price_invalid';
    next[k] = v;
  }
  next.updatedAt = new Date().toISOString();
  await tx((db) => {
    db.prices = next;
  });
  return 'ok';
}
