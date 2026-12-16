import { Link, useParams } from "react-router-dom";
import HistoryChart from "../components/HistoryChart";
import { formatDate } from "../lib/format";
import { getHistoryData } from "../lib/history";
import { useData } from "../lib/DataContext";

export default function History() {
  const { workoutId, exerciseId } = useParams<{ workoutId: string; exerciseId: string }>();
  const { getExercise, getWorkout } = useData();

  const workout = workoutId ? getWorkout(workoutId) : undefined;
  const exercise = exerciseId ? getExercise(exerciseId) : undefined;

  if (!workout || !exercise) {
    return (
      <div className="screen">
        <Link to="/" className="back-link">
          ← Home Workouts
        </Link>
        <p>Not found.</p>
      </div>
    );
  }

  const { points, skippedCount } = getHistoryData(exercise, workout.type);
  const hasSides = points.some((p) => p.side);
  // Most recent point per side — the chart shows weight over time, so reps
  // (and the exact latest value) are spelled out here instead.
  const latest = (["left", "right", undefined] as const)
    .map((side) => points.filter((p) => p.side === side).sort((a, b) => a.date.localeCompare(b.date)).pop())
    .filter((p): p is NonNullable<typeof p> => p !== undefined);
  const movementPath = `/workouts/${workout.id}/exercises/${exercise.id}`;

  return (
    <div className="screen">
      <Link to={movementPath} className="back-link">
        ← {exercise.name}
      </Link>
      <h1 className="screen-title">{workout.type === "gym" ? "Gym" : "Home"} History</h1>

      {points.length === 0 && <p className="empty-state">No progression history yet — this fills in as you adjust reps/weight over time.</p>}

      {points.length === 1 && (
        <p className="empty-state">
          Just one data point so far — {points[0].weight} lbs @ {points[0].reps} reps on{" "}
          {formatDate(points[0].date)}. A trend will show up after your next change.
        </p>
      )}

      {points.length > 1 && (
        <>
          <HistoryChart points={points} />
          {hasSides && (
            <div className="chart-legend">
              <span className="legend-item">
                <span className="legend-swatch chart-series-left" /> Left
              </span>
              <span className="legend-item">
                <span className="legend-swatch chart-series-right" /> Right
              </span>
            </div>
          )}
        </>
      )}

      {points.length > 1 && (
        <div className="chart-note">
          {latest.map((p) => (
            <div key={p.side ?? "combined"}>
              Latest{p.side ? ` ${p.side}` : ""}: {p.weight} lbs × {p.reps} reps ({formatDate(p.date)})
            </div>
          ))}
        </div>
      )}

      {skippedCount > 0 && (
        <p className="chart-note">
          {skippedCount} {skippedCount === 1 ? "entry isn't" : "entries aren't"} on the chart, which needs both a
          weight in pounds and a rep count.
        </p>
      )}

      <div className="detail-actions">
        <Link to={movementPath} className="edit-btn">
          Back to {exercise.name}
        </Link>
        <Link to={`/workouts/${workout.id}`} className="next-btn">
          Workout Overview
        </Link>
      </div>
    </div>
  );
}
