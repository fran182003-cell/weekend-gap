// Tests on a recording. The repository has none (data/README.md): these run only after `npm run snapshot` has written one to
// data/snapshot/ with your own key, and are skipped otherwise.
import { existsSync } from "node:fs";
import { resolveSnapshotDir } from "@/lib/data/snapshot";

const dir = resolveSnapshotDir("data/snapshot/latest");

/** Directory of the local recording, or null. */
export const RECORDING: string | null = dir && existsSync(dir) ? dir : null;
