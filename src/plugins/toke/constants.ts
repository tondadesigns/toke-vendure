import { PermissionDefinition } from '@vendure/core';

/** Permission donnée uniquement au rôle « Livreur ». */
export const courierPermission = new PermissionDefinition({
    name: 'TokeCourier',
    description: 'Accès à l’espace livreur Toke (ses propres courses uniquement)',
    assignable: true,
});

export const CASH_ON_DELIVERY_CODE = 'cash-on-delivery';
export const KINSHASA_SHIPPING_CODE = 'toke-livraison-kinshasa';
export const COURIER_ROLE_CODE = 'livreur';

/** Statuts côté restaurant. */
export const RESTAURANT_STATUSES = ['received', 'accepted', 'ready', 'rejected'] as const;
/** Statuts côté livraison. */
export const DELIVERY_STATUSES = [
    'not_started',
    'assigned',
    'picked_up',
    'delivered',
    'failed',
] as const;

export type KinZone = 'A' | 'B' | 'C' | 'D';

/** Communes de Kinshasa → zone tarifaire (identique à l’app). */
export const COMMUNE_TO_ZONE: Record<string, KinZone> = {
    gombe: 'A',
    lingwala: 'A',
    kintambo: 'A',
    barumbu: 'A',
    kinshasa: 'A',

    kalamu: 'B',
    bandalungwa: 'B',
    'kasa-vubu': 'B',
    kasavubu: 'B',
    ngaliema: 'B',
    'ngiri-ngiri': 'B',
    ngirngiri: 'B',
    selembao: 'B',
    bumbu: 'B',
    makala: 'B',

    limete: 'C',
    matete: 'C',
    lemba: 'C',
    kisenso: 'C',
    ngaba: 'C',
    'mont-ngafula': 'C',
    montngafula: 'C',

    masina: 'D',
    ndjili: 'D',
    "n'djili": 'D',
    kimbanseke: 'D',
    nsele: 'D',
    "n'sele": 'D',
    maluku: 'D',
};

/** Prix de livraison en USD, [zone restaurant][zone client]. */
export const GRID_USD: Record<KinZone, Record<KinZone, number>> = {
    A: { A: 1.5, B: 2.0, C: 2.5, D: 3.5 },
    B: { A: 2.0, B: 2.0, C: 2.5, D: 3.5 },
    C: { A: 2.5, B: 2.5, C: 3.0, D: 4.0 },
    D: { A: 3.5, B: 3.5, C: 4.0, D: 4.5 },
};

export const DELIVERY_FALLBACK_USD = 3.0;
export const DELIVERY_MIN_USD = 1.5;
export const DELIVERY_MAX_USD = 6.0;
export const SERVICE_FEE_USD = 1.0;

export function normText(s: string | null | undefined) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[’']/g, '')
        .replace(/\s+/g, ' ')
        .replace(/[.,;:()]/g, '')
        .trim();
}

export function detectCommune(text: string | null | undefined): string | null {
    const t = normText(text);
    if (!t) return null;
    // les clés les plus longues d’abord (« mont-ngafula » avant « ngaliema », etc.)
    const keys = Object.keys(COMMUNE_TO_ZONE).sort((a, b) => b.length - a.length);
    for (const k of keys) {
        if (t.includes(normText(k))) return k;
    }
    return null;
}

export function zoneOf(commune: string | null | undefined): KinZone | null {
    if (!commune) return null;
    return COMMUNE_TO_ZONE[normText(commune)] ?? detectZoneLoose(commune);
}

function detectZoneLoose(text: string): KinZone | null {
    const c = detectCommune(text);
    return c ? COMMUNE_TO_ZONE[c] : null;
}

export function deliveryFeeUSD(restaurantZone: KinZone | null, clientZone: KinZone | null) {
    const raw =
        restaurantZone && clientZone ? GRID_USD[restaurantZone][clientZone] : DELIVERY_FALLBACK_USD;
    const half = Math.round(raw * 2) / 2;
    return Math.max(DELIVERY_MIN_USD, Math.min(DELIVERY_MAX_USD, half));
}

/** Garde les 9 derniers chiffres d’un numéro congolais (ex. 812345678). */
export function phoneKey(phone: string | null | undefined): string {
    const digits = String(phone || '').replace(/\D+/g, '');
    return digits.slice(-9);
}

/** Format international +243XXXXXXXXX. */
export function phoneE164(phone: string | null | undefined): string {
    const key = phoneKey(phone);
    return key ? `+243${key}` : '';
}
