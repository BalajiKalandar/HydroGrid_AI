# Intelligent Audio: implementation specification (A0–A7)

Status: implemented on `main` (2026-12-23), from the owner-approved master prompt. Sound is supplementary to visual
evidence. It is not an engineering sensor and not a certified industrial alarm system.

## 1. Decisions made in A0

| Topic | Decision |
|---|---|
| Sources | Everything is procedural Web Audio (oscillators and filtered noise, `lib/audio/synth.ts`, `patterns.ts`). No recordings were bundled: none were needed for meaning, and procedural sources avoid licence risk, downloads and decoding while muted. Quality limit: textures are representative, not realistic field recordings. |
| Engine | One `AudioManager` (`lib/audio/manager.ts`), one lazily created `AudioContext`, one registered sink. The singleton is stored on `globalThis`, so StrictMode and HMR keep a single instance; HMR disposes it. |
| Bus | `lib/audioEvents.ts` was extended additively (no second bus). `useAudioAvailable()` is reactive. The real output status lives in `lib/audio/runtime.ts`: `muted`, `loading`, `enabled`, `blocked` or `unsupported`. |
| Step origin | `store.ts` adds `stepOrigin` (`playback`, `seek`, `loop`, `replay`, `presentation`) and `playSession`. Only the timeline timer sets `playback`. Explicit restart sets `replay` and starts a new session. Run, project and version switches also start a new session. |
| Preferences | Stored in their own key, `hydrogrid.audio`, versioned and validated (`prefs.ts`). `hydrogrid.prefs` is untouched. The enabled state is never persisted. |
| Wind | The run record has no wind field, so wind is always silent and reported as unsupported. |
| Thunder | Illustrative only, behind an explicit option that is off by default, and only in heavy rain. It is never presented as a detected storm. |
| Comparisons | Audio follows the single selected run only. A comparison never sounds two runs at once. |
| Background tab | Silent, with speech cancelled. Background alarms are not promised. |

## 2. Event-to-evidence mapping

| Sound | Source field (units) | Scope | Missing data | Category | Trigger | Spatial |
|---|---|---|---|---|---|---|
| Alarm by severity | anomaly `severity`, `detected_step`, `category`, `anomaly_id` | run (`simulation_run_id` must match the selected run) | no sound | alarms | Forward `playback` crosses `detected_step` | never |
| Escalation | Same asset and category, higher `severity` than already announced | session | no sound | alarms | As above | never |
| Recovery | Detector `end_step` + 1 crossed by playback; no other announced alarm active on the asset | session | no sound | alarms | As above | never |
| Acknowledgement | `POST /api/anomalies/:id/acknowledge` success (and the initial acknowledgement list) | run | n/a | (stops repeats) | API success only | n/a |
| Rain | `rainfall_mm` (mm/h). Bands: none 0, light < 2.5, moderate < 7.6, heavy ≥ 7.6 | step | null → silent | environment | Continuous | no |
| River | `natural_inflow_m3` ÷ run maximum | step | silent | environment | Continuous | CAT001 |
| Spillway | `upper_spill_m3 + lower_spill_m3` ÷ run maximum; silent at 0 | step | 0 | environment | Continuous | SPW001 |
| Reservoir | Upper fill (`upper_storage_end_m3` ÷ registry capacity) | step | silent | environment | Continuous | RES001 |
| Turbines | `hydro_unit_status`, `hydro_unit_power_w` ÷ registry `rated_power_w`, per unit (1–4) | step | silent | equipment | Running units with power above 0 | TRB00n |
| Penstock | `hydro_flow_m3_s` ÷ registry `max_flow_m3_s` | step | 0 | environment | Continuous | PST001 |
| Inverter | `solar_ac_w` ÷ plant AC capacity; silent at 0 (night is not a failure) | step | 0 | equipment | Continuous | SPP001 |
| Transformers | `main/distribution_transformer_loading_fraction`; de-energised on `grid_outage` / `transformer_outage` | step | silent | equipment | Continuous | TRF00n |
| Return pumps | `pump_unit_status`, power and flow above 0 per unit | step | silent | equipment | Continuous | PMP00n |
| Distribution pumps | DR-001 `distribution_pumping_w` (served power) ÷ run maximum | step | 0 | equipment | Continuous | WTP001 |
| Delivery water | Σ `supply.*.delivered_m3` ÷ run maximum. Independent of pumps (DR-002) | step | 0 | environment | Continuous | no |
| Tank release | DR-002 Σ `service_storage.*.release_m3` ÷ run maximum | step | 0 | environment | Continuous | no |
| Job notification | Job `status` transition seen in `/api/projects/:id/jobs` (completed, failed, cancelled) | project | none | notifications | Confirmed transition | no |
| Project action | Upload response status (accepted or rejected), `validate`, `approve`, `freeze`, `create` success or failure | project | none | notifications | After the API call returns | no |
| AI answered / error | Central AI request result (`ai.state`) | n/a | none | notifications | State change | no |
| Read aloud | Displayed `answer` text of the selected answer (`speech.request`) | answer | "no permitted voice" | voice | User click | no |
| Narration | The presentation chapter's own computed facts (same as the caption) | chapter | Skipped when the run is missing | voice | Chapter data loaded | no |
| Intro cues | `intro.stage` (store, generate, transmit, supply, ready) | n/a | n/a | notifications | Stage change while enabled and the intro score is not playing | no |
| Intro score | Story clock of the 3D intro (`lib/introStory.ts` levels) | n/a | n/a | master (explicit "Begin with sound" / Sound button) | Intro running with sound on | no |

Not sonified:
- injected scenario events (`active_events` truth);
- detector onset before detection;
- forecasts;
- clicks, hovers, slider moves, polling ticks, upload chunks;
- AI tokens.

## 3. Lifecycle and timeline policy

- Forward playback emits newly crossed detector events once per `anomaly_id` per playback session.
  - A skipped interval of up to 12 hours is coalesced. At most 3 alarm actions are kept, highest severity first, and the rest are counted (`coalesced`).
  - A longer interval is treated as a jump and stays silent.
- Seek, keyboard step, chart, heatmap or evidence clicks, run selection, presentation jumps and loop wrap recompute continuous state silently.
  - A backward seek does not reset dedup.
  - Explicit restart (Restart button, Space or Play at the end, the palette "Restart timeline") starts a new session and alarms can sound again.
- Pause fades all loops (1.2 s) and suspends critical repeats. Resume rebuilds the mix from the current hour without replaying onset.
- Critical alarms repeat every 7 s, at most 4 times, only while playing.
  - Repeats stop when the hour leaves the episode, on acknowledgement, on pause or on mute.
- Critical alarms duck environment and equipment, and cancel answer and narration speech.
- Speed changes only change the step rate. Patterns are never pitch-shifted or accelerated.
- A project, version or run switch, logout, session end, HMR or unmount stops loops, transients, repeats, pending timers and speech.
- A hidden tab or an off-screen canvas: the loops fade out and spatial frames go stale (flat mix). Returning recomputes the current state with no backlog.

Mixer:
- Effective gain = master × category (square-law slider, 0–100 %). This is not a dB or SPL value.
- The chain runs category buses → ducking bus (environment and equipment) → master → limiter (compressor, threshold −10 dB, ratio 12).
- Profiles:
  - Control room: alarms and notifications.
  - Immersive (default): adds environment and equipment.
  - Silent.
  - Custom.
- Defaults: master 60, alarms 80, environment 35, equipment 25, notifications 40, voice 60.

Bounds:
- At most 8 loops, strongest first, with each screen weighting its own phase.
- At most 4 transients, with a lower priority dropped first.
- Speech queue of 4, one utterance at a time.

## 4. Spatial handling

- **GIS:**
  - Asset anchors are converted to ECEF metres with `Cesium.Cartesian3.fromDegrees`. The listener is the camera `positionWC` and `rightWC`.
  - Reference distance is half the camera height (at least 400 m); the floor is reached at 10×.
  - Updates run after a rendered frame, at 8 Hz at most, only while the map is on screen.
- **Three.js:**
  - The engineering twins use representative scene positions. The site block uses `AudioAnchor`s on registry points.
  - Gain is relative in model units (not verified metres).
- **Priority:** twin > site block > GIS. A fresher frame from a more focused view is not overridden.
- Sources outside the view stay as a quieter, centred bed.
- When no frame has arrived for 2.5 s, the mix falls back to flat.
- Alarms and voice are never spatialised. There is no propagation, occlusion or reverberation modelling.

## 5. Voice

- **Web Speech API:**
  - English voices only.
  - Local voices (`localService`) are preferred.
  - Network voices need the explicit "Allow network voices" consent and are never used in Offline quality.
- **Announcements:**
  - Opt-in.
  - Deterministic templates in `announce.ts`, built from event fields only. No numbers are invented and no action is claimed.
- **Read aloud:**
  - Uses the displayed answer through `speakable()`: markdown, code and tables are removed, and units and asset codes are expanded.
  - Stop, plus pause and resume where the browser supports them.
  - The orb shows "speaking" only from speech callbacks.
- **Presentation narration:**
  - Opt-in.
  - The chapter's real facts are spoken after its data loads.
  - The next chapter, exit or Esc cancels it. The auto tour does not wait for narration.

## 6. Deviations and unsupported items

- No recorded audio assets. All sounds are procedural (see §1).
- Wind ambience is unsupported (no data).
- Breaker and switchgear clicks are not sounded: the engine models no breaker transitions.
- Treatment-plant ambience is folded into delivery water and distribution pumping.
- Twin spatial positions cover the representative scene layout, which draws 2 hydro units and 2 return pumps. Additional units are heard in the flat mix.
- The Asset Explorer audition is a 4 s on-demand sample. The explorer's own AssetViewer canvas does not publish spatial frames.
- Comparison runs are not mixed. The selected run is the single audible focus.
- Background-tab alarms are not supported.
- Verification needs a human ear. Automated checks confirm events, context state, loop counts and errors, not sound quality.
