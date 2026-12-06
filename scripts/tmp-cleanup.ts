import { cleanupTmpDirectory as removeTmpDirectory } from "./tmp-cleanup.mjs";

// The retry policy lives in tmp-cleanup.mjs because check scripts started with plain Node cannot load TypeScript.
// Check teardown runs while asynchronous writers such as Session JSONL files are still flushing, so the
// removal retries instead of failing with ENOTEMPTY or EBUSY on a slow or loaded runner.
export async function cleanupTmpDirectory(path: string): Promise<void> {
  await removeTmpDirectory(path);
}
