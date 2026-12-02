#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MANIFEST = {
  "lib/bursa-mesh.ts":
    "6e5dea3778c95da396a60e95dcd904318fa83b33c93c169ee35e884475afb5f8",
  "lib/bursa-trained-emos.ts":
    "bc5956b4cc7d210dfa91bd8d7e20c96aa6c9b989dd10b359409f3a89a1444a10",
  "lib/topographic-cressman.ts":
    "51717eb74db45e7786b9c24ac3d8e49120b6f8becb90a1c80bad0270fb6d068c",
  "lib/vertical-physics.ts":
    "86b36351548fc8b339fd8f5d175d7e62c83df222916cbf37efcee285df0ef884",
  "lib/emos-precip-fusion.ts":
    "2beae61285b8546fbbd864469e289a22c5003077705eaf233f9649bbcb2395e9",
  "lib/precip-engine.ts":
    "946608ffb88f5d778bd2e06e772ef4da1dea0602174d11a64bc991384180922a",
  "lib/radar-nowcast.ts":
    "f9db5ced2fb95e0e51eb4e9710e3bd32172900d95e1922c29cae749f12649c6e",
  "scripts/benchmark-bursa-365d.mjs":
    "75ca1d78cdd2ac5ed455e392d044e35f44f77a4dae39d3d82fb4ef298268b224",
  "reports/bursa-365d-benchmark.json":
    "88681c094bdcb6174c08f9ad55696d815271a30cd5ce2b313c40514300917651",
  "tests/bursa-mesh-cressman.test.ts":
    "96f4f126955005d756801319601c3dda3ee4eac8e9346acc079bcb9eedad69fd",
  "tests/atmos-v5-zero-drift.test.ts":
    "85bf13a552a02ad3f909ba68850533664752e373ffd85e427ed84c2b37bc110c"
};

const root = process.cwd();
let failed = false;
for (const [rel, expected] of Object.entries(MANIFEST)) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    console.error(`[SHA256-FAIL] Missing frozen Bursa file: ${rel}`);
    failed = true;
    continue;
  }
  const actual = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  if (actual !== expected) {
    console.error(`[SHA256-FAIL] ${rel}\n  expected: ${expected}\n  actual:   ${actual}`);
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
console.log(`[SHA256-OK] All ${Object.keys(MANIFEST).length} frozen Bursa TR-16 files verified byte-identical.`);
