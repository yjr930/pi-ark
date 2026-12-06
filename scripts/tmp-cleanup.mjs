import { rm } from "node:fs/promises";

// Check teardown runs while asynchronous writers such as Session JSONL files are still flushing,
// so a single removal attempt can hit ENOTEMPTY or EBUSY on a slow or loaded runner. Retrying keeps teardown tolerant.
export async function cleanupTmpDirectory(path) {
  await rm(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 250 });
}
