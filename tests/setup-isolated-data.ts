import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (
  !process.env.ATMOS_DATA_DIR &&
  !process.env.ATMOS_LEDGER_PATH &&
  !process.env.ATMOS_SNAPSHOT_PATH
) {
  const isolatedDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `atmos-vitest-${process.pid}-`)
  );
  process.env.ATMOS_DATA_DIR = isolatedDir;
  process.on("exit", () => {
    try {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup race on process exit
    }
  });
}
