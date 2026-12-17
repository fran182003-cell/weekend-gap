// sha256 of raw response bodies (server / scripts only: uses node:crypto).
import { createHash } from "node:crypto";

/** Hex sha256 of a body. Strings are hashed as UTF-8, which is how bodies are stored on disk. */
export function sha256Hex(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Size in bytes of a body as stored on disk (UTF-8 for strings). */
export function byteLength(body: string | Uint8Array): number {
  return typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.byteLength;
}
