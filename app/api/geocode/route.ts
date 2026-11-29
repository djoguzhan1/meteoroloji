import { NextRequest, NextResponse } from "next/server";
import { resolveGeocodeQuery } from "@/lib/geocode-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const q = (
    searchParams.get("q") ??
    searchParams.get("query") ??
    searchParams.get("name") ??
    ""
  ).trim();
  const countryHint =
    (
      searchParams.get("country") ??
      searchParams.get("cc") ??
      searchParams.get("countryCode") ??
      ""
    ).trim() || undefined;

  const results = await resolveGeocodeQuery(q, countryHint);
  const topProvince = results[0]?.provinceCode;

  const headers: Record<string, string> = {
    "Cache-Control": "public, s-maxage=300, stale-while-revalidate=900",
    Vary: "Accept-Encoding"
  };
  if (topProvince) {
    headers["X-Atmos-Province"] = topProvince;
  }

  return NextResponse.json({ results }, { headers });
}
