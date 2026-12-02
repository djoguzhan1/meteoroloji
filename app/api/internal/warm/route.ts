import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sanitizeTextForLogs } from "@/lib/open-meteo-client";
import {
  resolveWarmTier,
  runMgmL4HarvestBatch,
  runSynopticPrewarmBatch,
  type WarmMode
} from "@/lib/prewarm-engine";
import type { SynopticStreamKind } from "@/lib/synoptic-cube";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, must-revalidate"
} as const;

const VALID_SYNOPTIC_STREAMS = new Set<SynopticStreamKind>([
  "forecast",
  "hybrid",
  "ensemble",
  "subseasonal",
  "lagged",
  "aqi",
  "marmara-sst",
  "bursa-stencil",
  "bursa-microgrid-2d",
  "province-stencil"
]);

interface AuthCheckResult {
  ok: boolean;
  status?: 401 | 503;
  error?: string;
}

function verifyWarmSecret(request: NextRequest): AuthCheckResult {
  const configured = process.env.CRON_SECRET?.trim() ?? "";
  if (!configured) {
    return {
      ok: false,
      status: 503,
      error: "CRON_SECRET yapılandırılmamış."
    };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const candidate =
    bearerMatch?.[1]?.trim() ||
    request.headers.get("x-cron-secret")?.trim() ||
    "";

  if (!candidate) {
    return {
      ok: false,
      status: 401,
      error: "Yetkisiz ön-ısıtma isteği."
    };
  }

  const expectedBuf = Buffer.from(configured, "utf8");
  const candidateBuf = Buffer.from(candidate, "utf8");
  if (
    expectedBuf.byteLength !== candidateBuf.byteLength ||
    !crypto.timingSafeEqual(expectedBuf, candidateBuf)
  ) {
    return {
      ok: false,
      status: 401,
      error: "Yetkisiz ön-ısıtma isteği."
    };
  }

  return { ok: true };
}

interface ParsedWarmParams {
  mode: WarmMode;
  tierRaw: string | null;
  batchIndex: number;
  batchSize?: number;
  concurrency?: number;
  deriveModels: boolean;
  forceStreams?: SynopticStreamKind[];
}

function parseBooleanFlag(
  raw: unknown,
  defaultValue: boolean
): boolean {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") return raw;
  const norm = String(raw).trim().toLowerCase();
  if (norm === "0" || norm === "false" || norm === "no") return false;
  if (norm === "1" || norm === "true" || norm === "yes") return true;
  return defaultValue;
}

async function parseWarmRequestParams(
  request: NextRequest
): Promise<{ ok: true; value: ParsedWarmParams } | { ok: false; error: string }> {
  const { searchParams } = new URL(request.url);
  let bodyObj: Record<string, unknown> = {};

  if (request.method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      try {
        const parsed = await request.json();
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          bodyObj = parsed as Record<string, unknown>;
        }
      } catch {
        return { ok: false, error: "Geçersiz JSON istek gövdesi." };
      }
    }
  }

  const rawMode = String(
    bodyObj.mode ?? searchParams.get("mode") ?? "synoptic"
  )
    .trim()
    .toLowerCase();
  if (rawMode !== "synoptic" && rawMode !== "mgm-l4") {
    return {
      ok: false,
      error: "Geçersiz mode parametresi: 'synoptic' veya 'mgm-l4' olmalıdır."
    };
  }

  const rawTier =
    bodyObj.tier !== undefined && bodyObj.tier !== null
      ? String(bodyObj.tier).trim()
      : searchParams.get("tier")?.trim() ?? null;
  if (
    rawTier !== null &&
    rawTier !== "" &&
    rawTier.toUpperCase() !== "TOP16" &&
    rawTier.toUpperCase() !== "ALL_81"
  ) {
    return {
      ok: false,
      error: "Geçersiz tier parametresi: 'TOP16' veya 'ALL_81' olmalıdır."
    };
  }

  const rawBatch =
    bodyObj.batch ??
    bodyObj.batchIndex ??
    searchParams.get("batch") ??
    searchParams.get("batchIndex");
  let batchIndex = 0;
  if (rawBatch !== undefined && rawBatch !== null && String(rawBatch).trim() !== "") {
    const parsedBatch = Number(rawBatch);
    if (!Number.isInteger(parsedBatch) || parsedBatch < 0) {
      return {
        ok: false,
        error: "Geçersiz batch parametresi: 0 veya pozitif tam sayı olmalıdır."
      };
    }
    batchIndex = parsedBatch;
  }

  const rawBatchSize = bodyObj.batchSize ?? searchParams.get("batchSize");
  let batchSize: number | undefined;
  if (
    rawBatchSize !== undefined &&
    rawBatchSize !== null &&
    String(rawBatchSize).trim() !== ""
  ) {
    const parsedSize = Number(rawBatchSize);
    if (!Number.isInteger(parsedSize) || parsedSize < 1) {
      return {
        ok: false,
        error: "Geçersiz batchSize parametresi: pozitif tam sayı olmalıdır."
      };
    }
    batchSize = parsedSize;
  }

  const rawConcurrency = bodyObj.concurrency ?? searchParams.get("concurrency");
  let concurrency: number | undefined;
  if (
    rawConcurrency !== undefined &&
    rawConcurrency !== null &&
    String(rawConcurrency).trim() !== ""
  ) {
    const parsedConc = Number(rawConcurrency);
    if (!Number.isInteger(parsedConc) || parsedConc < 1) {
      return {
        ok: false,
        error: "Geçersiz concurrency parametresi: pozitif tam sayı olmalıdır."
      };
    }
    concurrency = parsedConc;
  }

  const deriveModels = parseBooleanFlag(
    bodyObj.deriveModels ?? searchParams.get("deriveModels"),
    true
  );

  const rawForceStreams =
    bodyObj.forceStreams ?? searchParams.get("forceStreams");
  let forceStreams: SynopticStreamKind[] | undefined;
  if (Array.isArray(rawForceStreams)) {
    const valid = rawForceStreams
      .map((s) => String(s).trim() as SynopticStreamKind)
      .filter((s) => VALID_SYNOPTIC_STREAMS.has(s));
    if (valid.length > 0) forceStreams = valid;
  } else if (typeof rawForceStreams === "string" && rawForceStreams.trim() !== "") {
    const valid = rawForceStreams
      .split(",")
      .map((s) => s.trim() as SynopticStreamKind)
      .filter((s) => VALID_SYNOPTIC_STREAMS.has(s));
    if (valid.length > 0) forceStreams = valid;
  }

  return {
    ok: true,
    value: {
      mode: rawMode,
      tierRaw: rawTier && rawTier !== "" ? rawTier : null,
      batchIndex,
      batchSize,
      concurrency,
      deriveModels,
      forceStreams
    }
  };
}

async function handleWarmRequest(request: NextRequest): Promise<NextResponse> {
  const auth = verifyWarmSecret(request);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status ?? 401, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = await parseWarmRequestParams(request);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const {
    mode,
    tierRaw,
    batchIndex,
    batchSize,
    concurrency,
    deriveModels,
    forceStreams
  } = parsed.value;

  try {
    if (mode === "mgm-l4") {
      const report = await runMgmL4HarvestBatch({
        batchIndex,
        ...(batchSize !== undefined ? { batchSize } : {}),
        ...(concurrency !== undefined ? { concurrency } : {})
      });
      return NextResponse.json(report, {
        status: 200,
        headers: NO_STORE_HEADERS
      });
    }

    const tier = resolveWarmTier(tierRaw);
    const report = await runSynopticPrewarmBatch({
      tier,
      batchIndex,
      ...(batchSize !== undefined ? { batchSize } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      deriveModels,
      ...(forceStreams ? { forceSynopticStreams: forceStreams } : {})
    });
    return NextResponse.json(report, {
      status: 200,
      headers: NO_STORE_HEADERS
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Ön-ısıtma işlemi başarısız oldu.";
    return NextResponse.json(
      { error: sanitizeTextForLogs(message).slice(0, 220) },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleWarmRequest(request);
}

export async function POST(request: NextRequest) {
  return handleWarmRequest(request);
}
