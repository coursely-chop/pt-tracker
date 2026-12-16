import seedData from "../data/seed-data.json";
import { withSettings } from "./settings";
import { DEFAULT_OWNED_DUMBBELLS, DEFAULT_OWNED_KETTLEBELLS, DEFAULT_OWNED_LOOP_BANDS } from "./equipment";
import type { Equipment, Exercise, ExerciseSettings, Note, Profile, SeedData, Workout, WorkoutCompletion } from "../types";

/** Workout shape before home/gym existed — every workout was implicitly a
 * home workout. */
interface LegacyWorkout {
  type?: Workout["type"];
}

/** Equipment shape before dumbbells/kettlebells were tracked separately — a
 * single undifferentiated free-weight list, implicitly assumed to be dumbbell
 * pairs (the only kind this app modeled at the time). Migrating treats that
 * whole list as dumbbells rather than splitting it by guessing. */
interface LegacyEquipment {
  ownedFreeWeights?: number[];
  ownedDumbbells?: number[];
  ownedKettlebells?: number[];
  ownedLoopBands?: string[];
  limitWeightToOwned?: boolean;
}

const STORAGE_KEY = "pt-tracker-data";
const UPDATED_AT_KEY = "pt-tracker-updated-at";

// Set only when deployed with the sync backend configured (see api/data.ts) —
// undefined in local dev, where there's no server behind /api/data anyway.
const SYNC_SECRET = import.meta.env.VITE_SYNC_SECRET as string | undefined;

function touchUpdatedAt(): void {
  localStorage.setItem(UPDATED_AT_KEY, new Date().toISOString());
}

/** Timestamp of the last write this device knows to be current — either a
 * real local edit, or a confirmed-in-sync moment with the cloud copy. Used
 * to decide, on load, whether the cloud or local copy is more current. */
export function getLocalUpdatedAt(): string | null {
  return localStorage.getItem(UPDATED_AT_KEY);
}

/** Fire-and-forget push of the current data to the cloud copy — localStorage
 * has already been written by the time this is called, so a failure here
 * (offline, cold start, sync not configured yet) never blocks or loses the
 * local save; the next successful save (or the next load's reconciliation)
 * catches it up. */
async function pushToCloud(data: SeedData): Promise<void> {
  if (!SYNC_SECRET) return;
  try {
    const resp = await fetch("/api/data", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sync-secret": SYNC_SECRET },
      body: JSON.stringify({ data }),
    });
    if (resp.ok) touchUpdatedAt();
  } catch {
    // offline or transient network failure — local save already succeeded.
  }
}

/** Cloud's current copy, for the once-per-load reconciliation in
 * DataContext. `reachable: false` covers every failure mode (offline, cold
 * start, sync not configured, a bad response) — the caller must treat that
 * as "unknown," never as "cloud confirmed empty." Conflating the two was a
 * real bug: on a failed fetch, the reconciliation fell back to pushing
 * local up, which — if local had just been wiped and reseeded to defaults
 * (the exact failure this sync exists to catch) — overwrote the last good
 * cloud copy with the empty reseeded one. Only a genuinely successful
 * response with no row yet counts as confirmed-empty. */
export async function fetchCloudData(): Promise<{ data: unknown; updatedAt: string | null; reachable: boolean }> {
  if (!SYNC_SECRET) return { data: null, updatedAt: null, reachable: false };
  try {
    const resp = await fetch("/api/data", { headers: { "x-sync-secret": SYNC_SECRET } });
    if (!resp.ok) return { data: null, updatedAt: null, reachable: false };
    const body = (await resp.json()) as { data: unknown; updatedAt: string | null };
    return { ...body, reachable: true };
  } catch {
    return { data: null, updatedAt: null, reachable: false };
  }
}

/** Pushes the given data to the cloud immediately — used by the load-time
 * reconciliation when local is the more current copy, distinct from the
 * fire-and-forget push every save already does. */
export function pushLocalToCloud(data: SeedData): void {
  void pushToCloud(data);
}

/** Shapes an exercise could take on before today's fields existed: `warmup`
 * was a free-text override (and, further back, `warmupSpec.reps` held
 * today's flat `warmupReps`) — neither converts to a real Load automatically,
 * so migrating just drops them in favor of the safe default (linked/
 * computed) rather than guessing. `target`/`warmupLoad` predate working
 * targets and warmup overrides being split by Home vs Gym — a single value
 * shared across every workout that referenced the exercise, regardless of
 * type. Migrating seeds both buckets from that one shared value (they only
 * diverge once one is actually edited), rather than discarding it. */
interface LegacyExerciseFields {
  warmup?: string | null;
  warmupSpec?: { reps: number };
  warmupReps?: number | null;
  warmupLoad?: Exercise["warmupLoads"]["home"];
  warmupLoads?: Exercise["warmupLoads"];
  target?: Exercise["targets"]["home"];
  targets?: Exercise["targets"];
}

/** What each tube-band color weighed, from when bands were picked by color
 * and summed. Kept only so older snapshots (and a stale copy on another
 * device that hasn't updated yet) can be converted to a plain lbs number. */
const LEGACY_BAND_WEIGHTS: Record<string, number> = { yellow: 10, blue: 20, green: 30, black: 40, red: 50 };

/** Rewrites every tube-band load found anywhere inside `value` — working
 * targets, either side, warmup overrides, history entries — from the old
 * `{ bands: [colors], overrideLbs? }` shape to `{ lbs }`. Runs on every load
 * and accepts both shapes, since an old-shaped copy can arrive at any time
 * (a phone still on the previous version pushing to the cloud). */
function convertBandLoads(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(convertBandLoads);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.kind === "band") {
      if (typeof obj.lbs === "number") return { kind: "band", lbs: obj.lbs };
      const colors = Array.isArray(obj.bands) ? (obj.bands as string[]) : [];
      const summed = colors.reduce((total, c) => total + (LEGACY_BAND_WEIGHTS[c] ?? 0), 0);
      const lbs = typeof obj.overrideLbs === "number" ? obj.overrideLbs : summed;
      return { kind: "band", lbs: lbs > 0 ? lbs : 10 };
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, convertBandLoads(v)]));
  }
  return value;
}

/** Migration-safe: older snapshots (local or cloud) predate the
 * completions/notes fields, older exercises predate the per-exercise tags
 * field, and older exercises still carry warmup as free text and/or
 * warmupSpec.reps instead of warmupReps/warmupLoad. Shared by loadData()
 * (localStorage) and the cloud-reconciliation path in DataContext, since a
 * cloud snapshot can be just as old-shaped as a local one. */
function migrate(parsed: Partial<SeedData>): SeedData {
  // seed-data.json's exercises are still shaped with the legacy single
  // target/warmupLoad (see LegacyExerciseFields) — only `id`/`warmupReps`
  // are read here, so there's no need to force the whole file through
  // today's Exercise shape just to look those two up.
  const seedExercises = seedData.exercises as unknown as { id: string; warmupReps: number | null }[];
  const exercises = (parsed.exercises ?? []).map((e) => {
      const legacy = e as Exercise & LegacyExerciseFields;
      const { warmup: _warmup, warmupSpec: _warmupSpec, ...rest } = legacy;
      // Backfills warmupReps from the current seed defaults only when the
      // field is truly absent (undefined) — a snapshot from before it
      // existed at all. `null` is a real, deliberate value now that Edit
      // Mode has a warmup enabled/disabled checkbox: it means "this
      // exercise's warmup is turned off," not "predates this field." Using
      // `??` here previously conflated the two, since it treats both
      // undefined and null as missing — that silently revived warmup on
      // every reload for any stock exercise where it had been turned off.
      const seedDefault = seedExercises.find((se) => se.id === legacy.id);
      const warmupReps =
        legacy.warmupReps !== undefined
          ? legacy.warmupReps
          : (legacy.warmupSpec?.reps ?? seedDefault?.warmupReps ?? null);
      const { target: _target, warmupLoad: _warmupLoad, ...restWithoutLegacyFields } = rest;
      return convertBandLoads({
        ...restWithoutLegacyFields,
        tags: legacy.tags ?? [],
        warmupReps,
        // Every real exercise this app has ever saved has always had a
        // `target` (it predates this file existing at all), so the fallback
        // here is never actually exercised against a genuinely blank record
        // — cast rather than threading `| undefined` through just for that.
        targets: legacy.targets ?? ({ home: legacy.target, gym: legacy.target } as Exercise["targets"]),
        warmupLoads: legacy.warmupLoads ?? { home: legacy.warmupLoad ?? null, gym: legacy.warmupLoad ?? null },
      }) as Exercise;
  });
  return {
    exercises,
    // Every workout gets its own copy of each exercise's setup. For data from
    // before that existed, it's snapshotted from the shared values here, so
    // nothing looks different until a workout is next edited.
    workouts: (parsed.workouts ?? []).map((w) =>
      withSettings({ ...w, type: (w as Workout & LegacyWorkout).type ?? "home" }, exercises)
    ),
    completions: parsed.completions ?? [],
    notes: parsed.notes ?? [],
    // Predates the Equipment screen (or predates the dumbbell/kettlebell split
    // within it) — defaults match what pickWarmupWeight already
    // assumed before there was a setting for it, so this migration doesn't
    // change anyone's computed warmup results.
    equipment: ((): Equipment => {
      const legacy = parsed.equipment as LegacyEquipment | undefined;
      return {
        ownedDumbbells: legacy?.ownedDumbbells ?? legacy?.ownedFreeWeights ?? DEFAULT_OWNED_DUMBBELLS,
        ownedKettlebells: legacy?.ownedKettlebells ?? DEFAULT_OWNED_KETTLEBELLS,
        ownedLoopBands: legacy?.ownedLoopBands ?? DEFAULT_OWNED_LOOP_BANDS,
        limitWeightToOwned: legacy?.limitWeightToOwned ?? true,
      };
    })(),
    // Predates the greeting name being editable — "Ben" matches what was
    // previously hardcoded in the Home Workouts header.
    profile: parsed.profile ?? { name: "Ben" },
  };
}

export function loadData(): SeedData {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    return migrate(JSON.parse(raw) as Partial<SeedData>);
  }

  // Routed through migrate() too — the seed file's exercises are still
  // shaped with the old single `target`/`warmupLoad` (see LegacyExerciseFields
  // above), so a brand-new install needs the same normalization an existing
  // user's data gets, rather than a second hand-maintained copy of it.
  const initial = migrate(seedData as unknown as Partial<SeedData>);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
  return initial;
}

/** Adopts a cloud snapshot as the new local truth — migrated the same way a
 * local snapshot would be, then written into localStorage so it survives
 * future loads without needing another round-trip to the cloud. */
export function adoptCloudData(rawCloudData: unknown): SeedData {
  const migrated = migrate(rawCloudData as Partial<SeedData>);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
  touchUpdatedAt();
  return migrated;
}

function saveData(data: SeedData): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  touchUpdatedAt();
  void pushToCloud(data);
}

/** Saves an edit made to an exercise from inside one workout: that workout's
 * settings for it, plus the exercise itself (name, history, starting values).
 * loadData() runs first, so every other workout already holds its own copy
 * before the shared starting values change. */
export function saveExerciseInWorkout(exercise: Exercise, workoutId: string, settings: ExerciseSettings): SeedData {
  const data = loadData();
  const next: SeedData = {
    ...data,
    exercises: data.exercises.map((e) => (e.id === exercise.id ? exercise : e)),
    workouts: data.workouts.map((w) =>
      w.id === workoutId ? { ...w, settings: { ...w.settings, [exercise.id]: settings } } : w
    ),
  };
  saveData(next);
  return next;
}

/** Appends a brand-new exercise (from the Create New Home Workout flow's inline "+ New Exercise"). */
export function addExercise(exercise: Exercise): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, exercises: [...data.exercises, exercise] };
  saveData(next);
  return next;
}

/** Appends a brand-new workout. */
export function addWorkout(workout: Workout): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, workouts: [...data.workouts, withSettings(workout, data.exercises)] };
  saveData(next);
  return next;
}

/** Replaces one workout in storage (by id) and persists the whole data set. */
export function saveWorkout(workout: Workout): SeedData {
  const data = loadData();
  // The builder hands back only the workout's structure, so carry over the
  // settings already stored for it — and give newly added exercises theirs.
  const next: SeedData = {
    ...data,
    workouts: data.workouts.map((w) =>
      w.id === workout.id
        ? withSettings({ ...workout, settings: { ...w.settings, ...workout.settings } }, data.exercises)
        : w
    ),
  };
  saveData(next);
  return next;
}

/** Permanently removes a workout, along with any completions logged against it —
 * a completion referencing a workout that no longer exists is meaningless, not
 * historical, so it isn't kept around as an orphan. */
export function deleteWorkout(workoutId: string): SeedData {
  const data = loadData();
  const next: SeedData = {
    ...data,
    workouts: data.workouts.filter((w) => w.id !== workoutId),
    completions: data.completions.filter((c) => c.workoutId !== workoutId),
  };
  saveData(next);
  return next;
}

/** Appends a workout completion record and persists the whole data set. */
export function saveCompletion(completion: WorkoutCompletion): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, completions: [...data.completions, completion] };
  saveData(next);
  return next;
}

/** Adds a new note (unknown id) or replaces an existing one (e.g. toggling pinned, editing text). */
export function saveNote(note: Note): SeedData {
  const data = loadData();
  const exists = data.notes.some((n) => n.id === note.id);
  const notes = exists ? data.notes.map((n) => (n.id === note.id ? note : n)) : [...data.notes, note];
  const next: SeedData = { ...data, notes };
  saveData(next);
  return next;
}

/** Permanently removes a note. */
export function deleteNote(noteId: string): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, notes: data.notes.filter((n) => n.id !== noteId) };
  saveData(next);
  return next;
}

/** Replaces the owned-equipment settings and persists the whole data set. */
export function saveEquipment(equipment: Equipment): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, equipment };
  saveData(next);
  return next;
}

/** Replaces the profile (currently just the greeting name) and persists the whole data set. */
export function saveProfile(profile: Profile): SeedData {
  const data = loadData();
  const next: SeedData = { ...data, profile };
  saveData(next);
  return next;
}

/** Current data as a pretty-printed JSON string, for a manual backup file —
 * this is the only durable protection against localStorage loss, since the
 * app has no backend. Goes through loadData() first so a backup taken before
 * a migration lands still exports today's shape, not whatever was on disk. */
export function exportDataAsJson(): string {
  return JSON.stringify(loadData(), null, 2);
}

/** Restores a previously exported backup, replacing everything currently in
 * storage. Only checks the top-level shape — a corrupt/unrelated file should
 * fail loudly here rather than silently produce a broken app afterward. */
export function restoreDataFromJson(json: string): void {
  const parsed = JSON.parse(json);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray(parsed.exercises) ||
    !Array.isArray(parsed.workouts) ||
    !Array.isArray(parsed.completions) ||
    !Array.isArray(parsed.notes) ||
    typeof parsed.equipment !== "object"
  ) {
    throw new Error("That doesn't look like a PT Tracker backup file.");
  }
  saveData(parsed as SeedData);
}
