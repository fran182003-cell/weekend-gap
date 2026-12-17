// The front-page case (A8, docs/METHODOLOGY.md, section 7): NVDAx, weekend of Nov 21–22, 2026 (Monday Nov 23).
// Only the instants to read are written here; every price, move and volume is read from the API response
// (`/api/ticker/NVDAx?weekend=2026-11-21`, served from the recorded snapshot).
import type { PathSpec } from "./desk";

export const CASE_TICKER = "NVDAx";
export const CASE_WEEKEND = "2026-11-21";

/**
 * Time the 8-K (event of Nov 22, Item 5.02) was accepted on SEC EDGAR, New York time, as shown on the filing index
 * (checked 2026-12-03, docs/METHODOLOGY.md, section 7). A corporate fact, not a market figure.
 */
export const CASE_8K_ACCEPTED_ET = "08:57:54";
export const CASE_8K_INDEX_URL = "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000090/0001045810-26-000090-index.html";

/** Hour-by-hour reading points: Friday close, Saturday, Sunday, Monday before and after the 09:30 ET open. */
export const CASE_PATH: readonly PathSpec[] = [
  { id: "fri", date: "2026-11-20", time: "15:55", label: "Fri 15:55 ET", note: "Friday close (C_fri)", kind: "last-traded" },
  { id: "sat", date: "2026-11-21", time: "12:00", label: "Sat 12:00 ET", note: "NYSE closed", kind: "last-traded" },
  { id: "sun", date: "2026-11-22", time: "19:00", label: "Sun 19:00 ET", note: "Weekend price (P_obs); board decision day", kind: "last-traded" },
  { id: "mon0825", date: "2026-11-23", time: "08:25", label: "Mon 08:25 ET", note: "Before the open", kind: "last-traded" },
  { id: "mon0855", date: "2026-11-23", time: "08:55", label: "Mon 08:55–09:00 ET", note: "Candle containing the 8-K acceptance", kind: "candle" },
  { id: "mon0930", date: "2026-11-23", time: "09:30", label: "Mon 09:30 ET", note: "NYSE open (O_mon)", kind: "last-traded" },
  { id: "mon1030", date: "2026-11-23", time: "10:30", label: "Mon 10:30 ET", note: "One hour after the open", kind: "last-traded" },
];

/** Window used to report the largest weekend candle: from the Friday close to the 8-K candle (NY times). */
export const CASE_QUIET_WINDOW = { from: { date: "2026-11-20", time: "16:00" }, until: { date: "2026-11-23", time: "08:55" } } as const;
/** Pre-open trading after the 8-K candle: 09:00 → 09:30 ET. */
export const CASE_PREOPEN_WINDOW = { from: { date: "2026-11-23", time: "09:00" }, until: { date: "2026-11-23", time: "09:30" } } as const;
