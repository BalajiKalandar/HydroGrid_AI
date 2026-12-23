/**
 * Audio preferences (A1): versioned, validated, stored locally in `hydrogrid.audio` (separate from display prefs so
 * old `hydrogrid.prefs` keep working). Volumes and switches persist; *enabled* never does: every page load starts
 * silent until the user explicitly enables audio. Nothing here contains project content.
 */
export type AudioCategory = 'alarms' | 'environment' | 'equipment' | 'notifications' | 'voice';
export type AudioProfile = 'control' | 'immersive' | 'silent' | 'custom';

export const AUDIO_CATEGORIES: { id: AudioCategory; label: string; hint: string }[] = [
  { id: 'alarms', label: 'Alarms', hint: 'Detector alarms by severity, escalation and recovery' },
  { id: 'environment', label: 'Environment', hint: 'Rain, river, reservoir and spillway water' },
  { id: 'equipment', label: 'Equipment', hint: 'Turbines, inverters, transformers and pumps (illustrative)' },
  { id: 'notifications', label: 'Notifications', hint: 'Job, upload, validation and AI completion' },
  { id: 'voice', label: 'Voice', hint: 'Spoken announcements and AI read-aloud' },
];

export const AUDIO_PROFILES: { id: AudioProfile; label: string; hint: string }[] = [
  { id: 'control', label: 'Control room', hint: 'Alarms and notifications only' },
  { id: 'immersive', label: 'Immersive', hint: 'Environment, equipment, alarms and notifications' },
  { id: 'silent', label: 'Silent', hint: 'Every category off' },
  { id: 'custom', label: 'Custom', hint: 'Your own mix' },
];

export interface AudioPrefsData {
  version: 1;
  master: number;
  categories: Record<AudioCategory, { on: boolean; volume: number }>;
  profile: AudioProfile;
  /** Pan and attenuate equipment and water sources by the GIS or 3D camera. */
  spatial: boolean;
  /** Speak short alarm and job announcements (voice category). */
  announce: boolean;
  /** Narrate presentation chapters from their real evidence. */
  narration: boolean;
  /** Preferred speech voice (voiceURI) or null for the first local voice. */
  voiceURI: string | null;
  rate: number;
  /** Explicit consent to use network (non-local) browser voices: the spoken text is sent to the voice provider. */
  remoteVoices: boolean;
  /** Illustrative thunder during heavy rain (never a detected weather event). Off by default. */
  thunder: boolean;
}

export const AUDIO_DEFAULTS: AudioPrefsData = {
  version: 1,
  master: 60,
  categories: {
    alarms: { on: true, volume: 80 }, environment: { on: true, volume: 35 }, equipment: { on: true, volume: 25 },
    notifications: { on: true, volume: 40 }, voice: { on: true, volume: 60 },
  },
  profile: 'immersive',
  spatial: true,
  announce: false,
  narration: false,
  voiceURI: null,
  rate: 1,
  remoteVoices: false,
  thunder: false,
};

const PROFILE_ON: Record<Exclude<AudioProfile, 'custom'>, Record<AudioCategory, boolean>> = {
  control: { alarms: true, environment: false, equipment: false, notifications: true, voice: true },
  immersive: { alarms: true, environment: true, equipment: true, notifications: true, voice: true },
  silent: { alarms: false, environment: false, equipment: false, notifications: false, voice: false },
};

export const clampVolume = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(100, v))) : fallback);

/** Validate stored data (any shape, any older version) into a complete preference record. */
export function sanitizeAudioPrefs(raw: unknown): AudioPrefsData {
  const d = AUDIO_DEFAULTS;
  if (!raw || typeof raw !== 'object') return structuredCloneSafe(d);
  const r = raw as Partial<AudioPrefsData> & { categories?: Record<string, { on?: unknown; volume?: unknown }> };
  const categories = {} as AudioPrefsData['categories'];
  for (const { id } of AUDIO_CATEGORIES) {
    const c = r.categories?.[id];
    categories[id] = { on: typeof c?.on === 'boolean' ? c.on : d.categories[id].on, volume: clampVolume(c?.volume, d.categories[id].volume) };
  }
  const bool = (v: unknown, f: boolean) => (typeof v === 'boolean' ? v : f);
  return {
    version: 1,
    master: clampVolume(r.master, d.master),
    categories,
    profile: AUDIO_PROFILES.some(p => p.id === r.profile) ? (r.profile as AudioProfile) : d.profile,
    spatial: bool(r.spatial, d.spatial),
    announce: bool(r.announce, d.announce),
    narration: bool(r.narration, d.narration),
    voiceURI: typeof r.voiceURI === 'string' && r.voiceURI.length < 300 ? r.voiceURI : null,
    rate: typeof r.rate === 'number' && Number.isFinite(r.rate) ? Math.max(0.6, Math.min(1.6, r.rate)) : d.rate,
    remoteVoices: bool(r.remoteVoices, d.remoteVoices),
    thunder: bool(r.thunder, d.thunder),
  };
}

function structuredCloneSafe(d: AudioPrefsData): AudioPrefsData { return JSON.parse(JSON.stringify(d)) as AudioPrefsData; }

/** Apply a profile: switches categories on/off, keeps volumes. */
export function applyProfile(p: AudioPrefsData, profile: AudioProfile): AudioPrefsData {
  if (profile === 'custom') return { ...p, profile };
  const on = PROFILE_ON[profile];
  const categories = Object.fromEntries(AUDIO_CATEGORIES.map(({ id }) => [id, { ...p.categories[id], on: on[id] }])) as AudioPrefsData['categories'];
  return { ...p, profile, categories };
}

/** Perceptual volume: slider 0–100 → linear gain (square law, so 50 % sounds about half as loud). */
export const sliderGain = (v: number) => { const x = Math.max(0, Math.min(100, v)) / 100; return x * x; };

/** Effective linear gain for a category: master × category (0 when switched off). Not a calibrated dB or SPL value. */
export function categoryGain(p: AudioPrefsData, c: AudioCategory) {
  const cat = p.categories[c];
  return cat.on ? sliderGain(p.master) * sliderGain(cat.volume) : 0;
}
