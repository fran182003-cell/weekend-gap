// Query parameters of the internal API, validated before any snapshot read (pure, isomorphic).
import { DEFAULT_OBSERVATION_POINT, OBSERVATION_POINTS, addDays, dayOfWeek, type ObservationPoint } from "../gap/calendar";
import { universeTicker, type UniverseTicker } from "../data/universe";

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `obs`: sat12 | sun12 | sun19 (default sun19). */
export function parseObservation(value: string | null | undefined): Parsed<ObservationPoint> {
  const v = value?.trim();
  if (!v) return { ok: true, value: DEFAULT_OBSERVATION_POINT };
  if (Object.hasOwn(OBSERVATION_POINTS, v)) return { ok: true, value: v as ObservationPoint };
  return { ok: false, message: `obs must be one of ${Object.keys(OBSERVATION_POINTS).join(", ")}` };
}

/**
 * `weekend`: a Saturday or Sunday (YYYY-MM-DD, New York date) → the weekend id (its Saturday). Absent → null (the
 * caller uses the latest recorded weekend).
 */
export function parseWeekend(value: string | null | undefined): Parsed<string | null> {
  const v = value?.trim();
  if (!v) return { ok: true, value: null };
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    return { ok: false, message: "weekend must be a date YYYY-MM-DD (the Saturday or Sunday of the weekend)" };
  }
  const dow = dayOfWeek(v);
  if (dow === 6) return { ok: true, value: v };
  if (dow === 0) return { ok: true, value: addDays(v, -1) };
  return { ok: false, message: "weekend must be a Saturday or a Sunday (New York date)" };
}

/** Ticker of the universe: `TSLAx`, `tslax` or the underlying `TSLA`. */
export function parseTicker(value: string | null | undefined): Parsed<UniverseTicker> {
  const v = value?.trim() ?? "";
  if (!/^[A-Za-z0-9.]{1,12}$/.test(v)) return { ok: false, message: "unknown ticker" };
  const u = universeTicker(v);
  return u ? { ok: true, value: u } : { ok: false, message: "unknown ticker" };
}
