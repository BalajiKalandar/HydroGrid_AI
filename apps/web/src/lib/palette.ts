/**
 * Display colours. Series colours follow the entity (never its rank) and come from the dark-mode
 * categorical slots validated against the panel surface #111b26 (dataviz validator: all checks pass;
 * worst adjacent CVD ΔE 10.1, normal-vision ΔE 21.1, all >= 3:1 contrast).
 * Status colours are reserved for state and always ship with an icon or label.
 */
export const SLOT = {
  blue: '#338ced', orange: '#e76624', aqua: '#00a888', yellow: '#d28e05',
  magenta: '#e24d8b', green: '#0aac23', violet: '#9887ef', red: '#eb6263',
} as const;

/** Fixed entity → colour map shared by charts, the map legend and the 3D views. */
export const ENTITY = {
  hydro: SLOT.blue,
  hydroUnit2: SLOT.aqua,
  solarClipped: SLOT.magenta,
  solar: SLOT.yellow,
  pump: SLOT.orange,
  export: SLOT.aqua,
  import: SLOT.violet,
  upper: SLOT.blue,
  lower: SLOT.aqua,
  inflow: SLOT.blue,
  rainfall: '#6f8296',
  environment: SLOT.green,
  municipal: SLOT.blue,
  industrial: SLOT.violet,
  agricultural: SLOT.yellow,
  leakage: SLOT.red,
  spill: SLOT.red,
  overflow: SLOT.magenta,
  grossHead: '#a3b3c3',
  netHead: SLOT.blue,
  mainTrf: '#a3b3c3',
  distTrf: SLOT.violet,
} as const;

/**
 * Validated stacking orders (adjacent pairs pass CVD and normal-vision checks on #111b26).
 * Electrical load categories follow the canonical slot order; water categories green→blue→yellow→violet.
 */
export const LOAD_GROUPS: { name: string; keys: string[]; color: string }[] = [
  { name: 'Residential', keys: ['residential'], color: SLOT.blue },
  { name: 'Return pumps', keys: ['return_pump'], color: SLOT.orange },
  // DR-001: distribution + irrigation pumping (split on P4); max 7 categorical slots, so related keys share one.
  { name: 'Water pumping', keys: ['water_distribution_pumping', 'irrigation_pumping'], color: SLOT.aqua },
  { name: 'Agricultural', keys: ['agricultural'], color: SLOT.yellow },
  { name: 'Commercial', keys: ['commercial'], color: SLOT.magenta },
  { name: 'Treatment + aux', keys: ['water_infrastructure', 'station_auxiliary'], color: SLOT.green },
  { name: 'Industrial', keys: ['industrial'], color: SLOT.violet },
];

export const STATUS = { ok: '#22c55e', warn: '#fbb315', serious: '#f18a59', crit: '#ef4444', off: '#6f8296' } as const;

export const PHASE_COLOR: Record<number, string> = { 1: SLOT.blue, 2: SLOT.yellow, 3: SLOT.violet, 4: SLOT.aqua };

/** Chart chrome per theme (U1). Series colours stay fixed; only surfaces, inks and grid lines follow the theme. */
export type Chrome = { surface: string; ink: string; ink2: string; ink3: string; grid: string; axis: string; cursor: string; tooltip: string; inactive: string };
export const CHROMES: Record<'cinematic' | 'light' | 'contrast', Chrome> = {
  cinematic: { surface: '#0b1524', ink: '#f1f5f9', ink2: '#a5b4c6', ink3: '#7c8da3', grid: '#16283a', axis: '#2a455d', cursor: '#f1f5f9', tooltip: '#091222', inactive: '#3b4b5c' },
  light: { surface: '#ffffff', ink: '#0b1524', ink2: '#3c4f66', ink3: '#5d7088', grid: '#e3e9f0', axis: '#b9c7d6', cursor: '#0b1524', tooltip: '#ffffff', inactive: '#b9c7d6' },
  contrast: { surface: '#05080d', ink: '#ffffff', ink2: '#dbe4ee', ink3: '#b4c2d2', grid: '#26323f', axis: '#6b819c', cursor: '#ffffff', tooltip: '#000000', inactive: '#6b819c' },
};
/** Default (cinematic) chrome for non-React callers. */
export const CHROME = CHROMES.cinematic;

/**
 * Dispatch mode identity (fixed per mode). Only three hues validate all-pairs, so the fourth mode
 * (manual) is a neutral ink and is always drawn dashed (secondary encoding).
 */
export const MODE_COLOR: Record<'water_priority' | 'grid_priority' | 'hybrid' | 'manual', string> = {
  water_priority: SLOT.blue, grid_priority: SLOT.orange, hybrid: SLOT.aqua, manual: '#c4d0dc',
};
export const MODE_DASHED: Record<string, boolean> = { manual: true };
