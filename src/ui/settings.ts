/** Player preferences, kept in local storage between visits. */
export type Graphics = 'auto' | 'high' | 'saver';

export interface Settings {
  sound: boolean;
  /** Sound volume, 0 to 1. */
  volume: number;
  haptics: boolean;
  traffic: boolean;
  graphics: Graphics;
}

const KEY = 'st-settings';
const DEFAULTS: Settings = { sound: true, volume: 0.8, haptics: true, traffic: true, graphics: 'auto' };

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const s: Settings = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
    if (!['auto', 'high', 'saver'].includes(s.graphics)) s.graphics = 'auto'; // older 'balanced'
    if (typeof s.volume !== 'number' || !(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings: Settings = typeof localStorage === 'undefined' ? { ...DEFAULTS } : load();

export function saveSettings(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}

/** A short vibration, if the player allows it and the device can. */
export function buzz(pattern: number | number[]): void {
  if (settings.haptics && typeof navigator !== 'undefined') navigator.vibrate?.(pattern);
}

/** How hard a new company starts. Only the opening bank balance differs. */
export const DIFFICULTY = {
  relaxed: { label: 'Relaxed', cash: 3_000_000, hint: 'Twice the usual capital. Room to experiment.' },
  standard: { label: 'Standard', cash: 1_500_000, hint: 'The intended challenge. Plan your first line well.' },
  tycoon: { label: 'Tycoon', cash: 800_000, hint: 'Half the capital. Every station has to pay for itself.' },
} as const;
export type Difficulty = keyof typeof DIFFICULTY;
