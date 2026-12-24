# Audio guide

HydroGrid AI has optional, simulation-driven sound:
- alarms by severity;
- rain and water;
- illustrative equipment;
- notifications;
- spoken announcements and AI read-aloud.

The full rules are in [specifications/INTELLIGENT_AUDIO_SPECIFICATION.md](specifications/INTELLIGENT_AUDIO_SPECIFICATION.md).

## Using it

1. Every page load starts **muted**. Click the speaker in the header and choose **Enable audio**, or press **M**. Browsers only allow audio to start from a click or key press. If the status says *Blocked*, click Enable again.
2. Pick a profile:
   - **Control room:** alarms and notifications only.
   - **Immersive:** adds water and equipment.
   - **Silent.**
   - **Custom.**
3. Set the master and category volumes. Use **Settings → Audio** for previews, spatial audio, voice and the illustrative thunder option.
4. Press **Play** on the timeline:
   - Ambience and equipment follow the selected hour and pause with the timeline.
   - A detector alarm sounds once when playback reaches its detection hour. Seeking or jumping never replays alarms.
   - **Restart** starts a fresh playback session.
5. In **Central AI**, use **Read aloud** on an answer (stop, pause and resume are there too). The orb shows *Reading answer aloud* while the voice speaks.
6. **Mute all** (or **M**) stops every sound and voice immediately.

**Intro soundtrack.** The 3D intro opens on a title card. **Begin with sound** enables audio (that click is the
gesture browsers require) and plays an original generated score, `lib/audio/introScore.ts`:
- the storm: a dark D-minor pad, wind, a distant thunder bed, heavy strikes (with a sub-bass punch) on each lightning
  flash in the clouds, then rain with thunder;
- when runoff reaches the project area the harmony turns to D major with a rising chime, and a warm piano-like melody
  with echo plays one motif per chapter (D, A, Bm, G, A, D), joined by a soft beat once the turbines run;
- river and penstock rush, turbine spin-up, electrical shimmer and crackle;
- a "life" arpeggio as water reaches the farms and town, and a pump heartbeat on the beat during the return;
- booms between chapters, risers into the reveals and a long final D.

It follows the story clock, so pause, chapter jumps and Skip stay in sync. *Begin silently* or doing nothing keeps the
intro silent; the **Sound** button turns the score on or off at any time. Audio stays enabled after the intro, as with
the header control.

Every alarm and state stays on screen with audio off. Equipment sounds are illustrative textures, not recordings or
measurements.

## Demo runbook

- **Before the demo:**
  - Choose the presentation laptop's speakers and set the OS volume to a moderate level.
  - Enable audio and run the **test** buttons in Settings → Audio. A double tick marks every preview.
  - Profile *Immersive*. Turn on *Presentation narration* if you want chapters read aloud.
  - Check that the voice list shows a *local* voice; otherwise leave voice off.
- **Monsoon** (SCN-002, Watershed): play through the rain peak to hear the rain intensity and spillway (only when spill > 0).
- **High solar** (SCN-004, Generation and Water): inverter hum with AC output; return pumps only when they actually run.
- **Leak** (SCN-009, Water): play from a few hours before the detection hour. The major alarm sounds once; acknowledge it in Anomalies.
- **Grid outage** (SCN-010, Electrical): transformer hum stops when de-energised. Tank-fed water can continue with pumps stopped (DR-002).
- **AI:** ask "Are we losing water anywhere?" and press Read aloud.
- **Offline:** audio needs no network. In Offline quality only local voices are used.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Status *Blocked* | The browser refused to start audio without a gesture. Click Enable again; check the site sound permission. |
| No sound while enabled | The timeline is paused (loops only play during playback), the category is off, or the OS volume or output device is muted. |
| Read aloud disabled | No speech engine, or only network voices without consent (Settings → Audio → Allow network voices). |
| Silence in a background tab | By design: hidden tabs are silent. |
| Spatial status "flat mix" | No visible map or 3D view, or spatial audio is off. |

## For developers

- **Code:**
  - `lib/audio/`:
    - `manager.ts`: engine, mixer and scheduler.
    - `alarmPolicy.ts`, `mixPlan.ts`, `snapshot.ts`, `spatial.ts`, `speakable.ts`, `announce.ts`, `prefs.ts`: pure logic, tested.
    - `synth.ts`, `patterns.ts`: procedural sounds.
    - `introScore.ts`: the intro soundtrack, started through `AudioManager.startIntroScore()`.
    - `speech.ts`, `runtime.ts`: speech and status stores.
  - `lib/audioBridge.ts` feeds the engine.
  - UI:
    - `components/AudioControls.tsx`;
    - `components/SpatialAudio.tsx` (R3F probe and anchors);
    - the GIS adapter in `GisMap.tsx`.
- **Twin water previews:** while a 3D equipment twin shows a water preview (solar Calm / Moderate / Rough, hydro
  High / Low / Spill), `EquipmentTwin.tsx` calls `AudioManager.setPreviewLoops()` with ambience that matches the
  picture: the `waves` loop scaled by wave state, reservoir lapping, or spill plus river. These loops are illustrative,
  not run data; they follow the normal mute, master volume and hidden-tab rules, and are cleared when the preview
  closes. The solar twin keeps a wave loop while open (the array floats on water); hydro previews fall silent in Live.
- **Events:** emit through `emitAudio` from `lib/audioEvents.ts`. Never play sound from a component. Notify only on confirmed results (API success), never on clicks.
- **Tests:** `node --test src/lib/audio/audio.test.ts` (part of `pnpm test`).
- **Diagnostics:** in dev, `globalThis.__hydrogridAudioManager.diagnostics()` returns context state, loop ids, transients, repeats, spatial owner and speech busy. It contains no text content.
- **Do not:**
  - create another `AudioContext` or a `THREE.AudioListener`;
  - load audio from a CDN;
  - sonify injected scenario truth or forecasts;
  - add sounds to clicks or hovers.
