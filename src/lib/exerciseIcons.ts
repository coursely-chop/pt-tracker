import { EXERCISE_ICONS, type ExerciseIconDef } from "./exerciseIconData";
import type { ExerciseTarget, Load } from "../types";

export type { ExerciseIconDef };

/** One icon per resistance type, so an exercise list isn't a column of
 * identical rows. Derived, never stored — change an exercise's resistance
 * type and its icon follows. */
const ICON_KEY_BY_KIND: Record<Load["kind"], string> = {
  freeWeight: "fitness_center",
  machine: "precision_manufacturing",
  band: "cable",
  loopBand: "all_inclusive",
  ptBand: "cable",
  bodyweight: "accessibility_new",
};

export function iconForKind(kind: Load["kind"]): ExerciseIconDef {
  return EXERCISE_ICONS.find((i) => i.key === ICON_KEY_BY_KIND[kind]) ?? EXERCISE_ICONS[0];
}

/** The icon for an exercise as set up in one workout (or its starting values),
 * from that target's resistance type. */
export function resolveExerciseIcon(target: ExerciseTarget): ExerciseIconDef {
  return iconForKind(target.load?.kind ?? target.sides?.left.load.kind ?? "bodyweight");
}
