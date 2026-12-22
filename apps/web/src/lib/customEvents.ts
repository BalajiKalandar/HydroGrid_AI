import type { v1 } from '@hydrogrid/contracts';

export type CustomEvent = NonNullable<v1.RunRequest['extra_events']>[number];
export type EventType = CustomEvent['event_type'];

/** Modelled what-if events and the registry assets each can target (mirrors the engine's PhysicalEvent rules). */
export const EVENT_CATALOG: Record<EventType, { label: string; targets: string[]; leak?: boolean }> = {
  turbine_trip: { label: 'Turbine trip', targets: ['HG001-P2-TRB001', 'HG001-P2-TRB002'] },
  pump_trip: { label: 'Return pump trip', targets: ['HG001-P4-PMP001', 'HG001-P4-PMP002'] },
  grid_outage: { label: 'Grid outage', targets: ['HG001-P3-GRD001'] },
  transformer_outage: { label: 'Distribution transformer outage', targets: ['HG001-P3-TRF002', 'HG001-P3-TRF003'] },
  pipeline_leak: { label: 'Pipeline leak', targets: ['HG001-P4-MZN001'], leak: true },
};
export const MAX_CUSTOM_EVENTS = 6;
export const LEAK_MAX_M3_S = 0.1;

export function newEvent(type: EventType = 'pump_trip'): CustomEvent {
  return { event_type: type, target_asset_code: EVENT_CATALOG[type].targets[0], start_offset_h: 12, duration_h: 4,
    parameters: EVENT_CATALOG[type].leak ? { leak_m3_s: 0.02 } : {} };
}

/** Same-type change keeps timing; a type change resets target and parameters to valid values. */
export function withType(e: CustomEvent, type: EventType): CustomEvent {
  return { ...newEvent(type), start_offset_h: e.start_offset_h, duration_h: e.duration_h };
}

const overlaps = (a: CustomEvent, b: CustomEvent) =>
  a.event_type === b.event_type && a.target_asset_code === b.target_asset_code
  && a.start_offset_h < b.start_offset_h + b.duration_h && b.start_offset_h < a.start_offset_h + a.duration_h;

/** Problems the engine would reject, as readable messages (empty when the set is valid). */
export function eventProblems(events: CustomEvent[], hours: number, scenarioEvents: CustomEvent[] = []): string[] {
  const out: string[] = [];
  if (events.length > MAX_CUSTOM_EVENTS) out.push(`At most ${MAX_CUSTOM_EVENTS} custom events.`);
  events.forEach((e, i) => {
    const n = `Event ${i + 1}`;
    if (!Number.isInteger(e.start_offset_h) || e.start_offset_h < 0 || e.start_offset_h >= hours) out.push(`${n}: start must be within the ${hours} h run.`);
    if (!Number.isInteger(e.duration_h) || e.duration_h < 1) out.push(`${n}: duration must be at least 1 h.`);
    if (!EVENT_CATALOG[e.event_type].targets.includes(e.target_asset_code)) out.push(`${n}: ${e.target_asset_code} cannot have a ${EVENT_CATALOG[e.event_type].label.toLowerCase()}.`);
    if (EVENT_CATALOG[e.event_type].leak) {
      const q = e.parameters.leak_m3_s;
      if (!(q > 0 && q <= LEAK_MAX_M3_S)) out.push(`${n}: leak rate must be above 0 and at most ${LEAK_MAX_M3_S} m³/s.`);
    }
    if (events.slice(0, i).some(f => overlaps(e, f))) out.push(`${n}: overlaps another custom event on the same asset.`);
    if (scenarioEvents.some(f => overlaps(e, f))) out.push(`${n}: overlaps the scenario's own event on the same asset.`);
  });
  return out;
}

export function eventLabel(e: CustomEvent): string {
  const rate = EVENT_CATALOG[e.event_type].leak ? ` ${e.parameters.leak_m3_s} m³/s` : '';
  return `${EVENT_CATALOG[e.event_type].label}${rate} · ${e.target_asset_code.slice(9)} · hour ${e.start_offset_h + 1}–${e.start_offset_h + e.duration_h}`;
}
