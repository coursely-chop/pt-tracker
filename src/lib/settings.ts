import type { Exercise, ExerciseSettings, Workout } from "../types";

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** What an exercise starts as when it's added to a workout of this kind: the
 * values last saved for it in that kind of workout (see Exercise.targets). */
export function defaultSettings(exercise: Exercise, venue: Workout["type"]): ExerciseSettings {
  return copy({
    target: exercise.targets[venue],
    warmupLoad: exercise.warmupLoads[venue],
    warmupReps: exercise.warmupReps,
  });
}

/** How this exercise is set up *in this workout* — the one place to read
 * weights, reps and warmup from. */
export function settingsFor(workout: Workout, exercise: Exercise): ExerciseSettings {
  return workout.settings?.[exercise.id] ?? defaultSettings(exercise, workout.type);
}

/** Gives every exercise in the workout its own stored settings, leaving ones
 * it already has untouched. This is what makes workouts independent: without
 * a stored copy, a workout would keep following the shared starting values
 * and change whenever another workout was edited. */
export function withSettings(workout: Workout, exercises: Exercise[]): Workout {
  const settings = { ...workout.settings };
  for (const superset of workout.supersets) {
    for (const slot of superset.slots) {
      for (const id of slot.exerciseIds) {
        const exercise = exercises.find((e) => e.id === id);
        if (exercise && !settings[id]) settings[id] = defaultSettings(exercise, workout.type);
      }
    }
  }
  return { ...workout, settings };
}
