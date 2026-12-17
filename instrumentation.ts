// Server start-up (Next.js instrumentation hook). Warms the recorded snapshot: reading and validating ~580 gzip
// bodies and measuring the default board takes about 2 s the first time, which would land on the first visitor.
// Everything it builds lives in process-wide singletons (`getDataSource`, `gapDataFor`), so the first request reuses it.
// It never calls CoinGecko or the Solana RPC: it only reads files in `data/snapshot/`. If anything fails it stays quiet
// and the first request does the work as before.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { getDataSource } = await import("./lib/data/source");
    const { buildBoard } = await import("./lib/api/build");
    const { DEFAULT_OBSERVATION_POINT } = await import("./lib/gap/calendar");
    const ds = getDataSource();
    await buildBoard({ status: ds.status(), snapshot: ds.snapshot() }, { weekend: null, obs: DEFAULT_OBSERVATION_POINT });
  } catch {
    // Warm-up only: the request path reports real errors.
  }
}
