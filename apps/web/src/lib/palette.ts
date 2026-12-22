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

/** Chart chrome on the dark panel surface. */
export const CHROME = {
  surface: '#111b26', ink: '#e6edf3', ink2: '#a3b3c3', ink3: '#6f8296', grid: '#1f2d3c', axis: '#33475c', cursor: '#e6edf3',
} as const;

/**
 * Dispatch mode identity (fixed per mode). Only three hues validate all-pairs, so the fourth mode
 * (manual) is a neutral ink and is always drawn dashed (secondary encoding).
 */
export const MODE_COLOR: Record<'water_priority' | 'grid_priority' | 'hybrid' | 'manual', string> = {
  water_priority: SLOT.blue, grid_priority: SLOT.orange, hybrid: SLOT.aqua, manual: '#c4d0dc',
};
export const MODE_DASHED: Record<string, boolean> = { manual: true };
