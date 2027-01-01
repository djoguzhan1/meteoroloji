#!/usr/bin/env python3
"""
Unit tests for Bursa 7-Phenomenon Meteorological Brain (`ml/bursa-brain/train_bursa_brain.py`).
"""

from __future__ import annotations

import ast
import datetime as dt
import json
from pathlib import Path
import re
import struct
import sys
import tempfile
import unittest
import zlib

import numpy as np

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[1]
WEIGHTS_PATH = REPO_ROOT / "lib" / "bursa-brain-weights.json"
CACHE_REAL_DIR = REPO_ROOT / ".cache" / "bursa-brain-real"

if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

import real_data_pipeline as rdp  # noqa: E402
import train_bursa_brain as brain  # noqa: E402


def make_base_sample(**overrides) -> dict:
    base = {
        "pointId": "bursa-osmangazi-etek-tr",
        "districtKey": "osmangazi",
        "nameTr": "Osmangazi",
        "subBasin": "CENTRAL_OVA_FOOTHILL",
        "lat": 40.1965,
        "lon": 29.0385,
        "elevationM": 205.0,
        "temp2mC": 14.0,
        "wetBulbC": 10.0,
        "dewPointC": 6.5,
        "rhPct": 60.0,
        "windSpeedKmh": 10.0,
        "windGustKmh": 18.0,
        "windDirDeg": 45.0,
        "pressureMslHpa": 1016.0,
        "pressureDelta3hHpa": 0.2,
        "precipMmHr": 0.0,
        "precip3hAccumMm": 0.0,
        "precip24hAccumMm": 0.0,
        "snowfallCmHr": 0.0,
        "radarDbz": 0.0,
        "radarGrowthDbzPerMin": 0.0,
        "radarAdvectionSpeedKmh": 18.0,
        "radarAdvectionFromDeg": 270.0,
        "capeJkg": 10.0,
        "cinJkg": -20.0,
        "liftedIndex": 3.5,
        "kIndex": 12.0,
        "lpiJkg": 0.0,
        "bulkShear06Kt": 14.0,
        "temp850C": 5.0,
        "temp700C": -4.0,
        "temp500C": -20.0,
        "verticalVelocity700Ms": 0.0,
        "freezingLevelM": 2400.0,
        "snowLineM": 2180.0,
        "meltingEnergyJkg": 120.0,
        "marmaraSstC": 13.5,
        "westBlackSeaSstC": 12.3,
        "dualSeaFetchKm": 0.0,
        "dekActive": False,
        "adaptiveZrMultiplier": 1.0,
        "adaptiveConfidence": 0.72,
        "etaMinutes": None,
    }
    base.update(overrides)
    return base


class BursaBrainPythonTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not WEIGHTS_PATH.exists():
            bundle = brain.train_and_calibrate(epochs=30)
            with WEIGHTS_PATH.open("w", encoding="utf-8") as f:
                json.dump(bundle, f, indent=2)
                f.write("\n")
        with WEIGHTS_PATH.open("r", encoding="utf-8") as f:
            cls.bundle = json.load(f)

    def test_schema_and_40_features(self) -> None:
        self.assertEqual(len(self.bundle["featureNames"]), 40)
        self.assertEqual(tuple(self.bundle["featureNames"]), brain.BURSA_BRAIN_FEATURE_NAMES)
        self.assertEqual(tuple(self.bundle["subBasinOrder"]), brain.BURSA_SUB_BASIN_ORDER)
        self.assertEqual(tuple(self.bundle["phenomenonOrder"]), brain.BURSA_PHENOMENON_IDS)
        self.assertEqual(len(self.bundle["scalerMean"]), 40)
        self.assertEqual(len(self.bundle["scalerStd"]), 40)
        for p in brain.BURSA_PHENOMENON_IDS:
            self.assertIn(p, self.bundle["heads"])
            self.assertGreater(self.bundle["heads"][p]["plattTau"], 0.0)

    def test_deterministic_null_imputation(self) -> None:
        s_null = make_base_sample(
            elevationM=205.0,
            temp2mC=10.0,
            temp850C=None,
            temp700C=None,
            temp500C=None,
            verticalVelocity700Ms=None,
            freezingLevelM=None,
            snowLineM=None,
            marmaraSstC=None,
            westBlackSeaSstC=None,
            etaMinutes=None,
        )
        v1 = brain.build_feature_vector(s_null)
        v2 = brain.build_feature_vector(s_null)
        np.testing.assert_allclose(v1, v2, atol=0.0)
        self.assertEqual(v1.shape, (40,))
        self.assertTrue(np.all(np.isfinite(v1)))
        expected_t850 = 10.0 - (1480.0 - 205.0) * 0.0062
        self.assertAlmostEqual(float(v1[22]), expected_t850, places=4)
        self.assertAlmostEqual(float(v1[23]), expected_t850 - 9.2, places=4)
        self.assertAlmostEqual(float(v1[24]), expected_t850 - 9.2 - 16.5, places=4)
        self.assertAlmostEqual(float(v1[25]), 0.0, places=5)
        self.assertAlmostEqual(float(v1[33]), 0.0, places=5)

        s_eta_zero = make_base_sample(etaMinutes=0)
        self.assertAlmostEqual(float(brain.build_feature_vector(s_eta_zero)[33]), 1.0, places=5)
        s_eta_90 = make_base_sample(etaMinutes=90)
        self.assertAlmostEqual(float(brain.build_feature_vector(s_eta_90)[33]), 0.5, places=5)

    def test_seven_distinct_bursa_scenarios(self) -> None:
        # 1. Keles dry snow
        keles_snow = make_base_sample(
            pointId="tr-16-keles",
            districtKey="keles",
            nameTr="Keles",
            subBasin="SOUTH_ULUDAG_MOUNTAIN",
            elevationM=1063.0,
            temp2mC=-3.8,
            wetBulbC=-4.4,
            dewPointC=-5.2,
            rhPct=90.0,
            windSpeedKmh=14.0,
            windGustKmh=22.0,
            precipMmHr=2.2,
            precip3hAccumMm=5.8,
            precip24hAccumMm=16.0,
            snowfallCmHr=3.0,
            radarDbz=27.0,
            temp850C=-6.8,
            temp700C=-16.5,
            temp500C=-33.0,
            verticalVelocity700Ms=0.18,
            freezingLevelM=450.0,
            snowLineM=230.0,
            meltingEnergyJkg=0.0,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, keles_snow)
        self.assertGreater(res["snow"]["probability"], 0.70)
        self.assertLess(res["extreme_rainfall"]["probability"], 0.15)
        self.assertLess(res["blizzard"]["probability"], 0.30)

        # 2. Mudanya DEK graupel
        mudanya_graupel = make_base_sample(
            pointId="bursa-mudanya-tr",
            districtKey="mudanya",
            nameTr="Mudanya",
            subBasin="MARMARA_COAST_GULF",
            elevationM=15.0,
            temp2mC=1.6,
            wetBulbC=0.4,
            dewPointC=-0.6,
            rhPct=85.0,
            windSpeedKmh=24.0,
            windGustKmh=38.0,
            precipMmHr=3.8,
            precip3hAccumMm=6.5,
            snowfallCmHr=2.4,
            radarDbz=37.0,
            radarGrowthDbzPerMin=0.04,
            capeJkg=145.0,
            liftedIndex=-0.5,
            kIndex=23.0,
            temp850C=-8.5,
            temp700C=-19.0,
            temp500C=-36.5,
            verticalVelocity700Ms=0.32,
            freezingLevelM=320.0,
            snowLineM=100.0,
            meltingEnergyJkg=4.2,
            marmaraSstC=9.5,
            westBlackSeaSstC=8.2,
            dualSeaFetchKm=115.0,
            dekActive=True,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, mudanya_graupel)
        self.assertGreater(res["graupel"]["probability"], 0.70)

        # 3. Osmangazi heavy large-flake snow (lapa lapa)
        osmangazi_lapa = make_base_sample(
            pointId="bursa-osmangazi-etek-tr",
            districtKey="osmangazi",
            nameTr="Osmangazi",
            subBasin="CENTRAL_OVA_FOOTHILL",
            elevationM=205.0,
            temp2mC=0.7,
            wetBulbC=0.2,
            dewPointC=-0.2,
            rhPct=94.0,
            windSpeedKmh=11.0,
            windGustKmh=19.0,
            precipMmHr=5.4,
            precip3hAccumMm=13.5,
            precip24hAccumMm=26.0,
            snowfallCmHr=4.5,
            radarDbz=34.0,
            capeJkg=18.0,
            temp850C=-5.2,
            temp700C=-14.6,
            temp500C=-31.0,
            verticalVelocity700Ms=0.22,
            freezingLevelM=420.0,
            snowLineM=200.0,
            meltingEnergyJkg=4.8,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, osmangazi_lapa)
        self.assertGreater(res["heavy_large_flake_snow"]["probability"], 0.70)
        self.assertLess(res["blizzard"]["probability"], 0.25)

        # 4. Uludağ blizzard (tipi)
        uludag_tipi = make_base_sample(
            pointId="bursa-uludag-tr",
            districtKey="uludag",
            nameTr="Uludağ (Oteller / Zirve)",
            subBasin="SOUTH_ULUDAG_MOUNTAIN",
            elevationM=1850.0,
            temp2mC=-7.5,
            wetBulbC=-8.1,
            dewPointC=-8.8,
            rhPct=92.0,
            windSpeedKmh=58.0,
            windGustKmh=86.0,
            precipMmHr=3.2,
            precip3hAccumMm=9.0,
            precip24hAccumMm=28.0,
            snowfallCmHr=4.2,
            radarDbz=31.0,
            temp850C=-9.0,
            temp700C=-18.5,
            temp500C=-35.0,
            verticalVelocity700Ms=0.25,
            freezingLevelM=300.0,
            snowLineM=100.0,
            meltingEnergyJkg=0.0,
            dekActive=True,
            dualSeaFetchKm=95.0,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, uludag_tipi)
        self.assertGreater(res["blizzard"]["probability"], 0.75)
        self.assertGreater(res["snow"]["probability"], 0.70)

        # 5. Nilüfer extreme rainfall
        nilufer_rain = make_base_sample(
            pointId="bursa-nilufer-tr",
            districtKey="nilufer",
            nameTr="Nilüfer",
            subBasin="CENTRAL_OVA_FOOTHILL",
            elevationM=105.0,
            temp2mC=11.5,
            wetBulbC=10.6,
            dewPointC=9.9,
            rhPct=91.0,
            windSpeedKmh=22.0,
            windGustKmh=36.0,
            precipMmHr=16.5,
            precip3hAccumMm=44.0,
            precip24hAccumMm=88.0,
            radarDbz=45.0,
            capeJkg=120.0,
            kIndex=25.0,
            temp850C=4.5,
            temp700C=-4.5,
            temp500C=-20.0,
            verticalVelocity700Ms=0.35,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, nilufer_rain)
        self.assertGreater(res["extreme_rainfall"]["probability"], 0.70)
        self.assertLess(res["snow"]["probability"], 0.10)

        # 6. İnegöl flash convective burst
        inegol_flash = make_base_sample(
            pointId="bursa-inegol-tr",
            districtKey="inegol",
            nameTr="İnegöl",
            subBasin="EAST_YENISEHIR_INEGOL",
            elevationM=295.0,
            temp2mC=22.0,
            wetBulbC=18.2,
            dewPointC=16.4,
            rhPct=72.0,
            windSpeedKmh=18.0,
            windGustKmh=48.0,
            precipMmHr=34.0,
            precip3hAccumMm=48.0,
            precip24hAccumMm=54.0,
            radarDbz=54.0,
            radarGrowthDbzPerMin=0.12,
            radarAdvectionSpeedKmh=12.0,
            capeJkg=1450.0,
            cinJkg=-15.0,
            liftedIndex=-4.8,
            kIndex=34.0,
            lpiJkg=5.2,
            bulkShear06Kt=28.0,
            temp850C=13.5,
            temp700C=2.5,
            temp500C=-17.5,
            verticalVelocity700Ms=0.55,
            etaMinutes=0,
        )
        res = brain.infer_single_sample(self.bundle, inegol_flash)
        self.assertGreater(res["flash_extreme_rainfall"]["probability"], 0.75)
        self.assertGreater(res["thunderstorm_lightning"]["probability"], 0.70)

        # 7. Orhaneli dry/clear vs storm & cold thundersnow
        dry_decoy = make_base_sample(
            pointId="tr-16-orhaneli",
            districtKey="orhaneli",
            nameTr="Orhaneli",
            subBasin="SOUTH_ULUDAG_MOUNTAIN",
            elevationM=522.0,
            temp2mC=18.0,
            wetBulbC=11.0,
            dewPointC=3.0,
            rhPct=36.0,
            windSpeedKmh=28.0,
            windGustKmh=48.0,
            precipMmHr=0.0,
            radarDbz=8.0,
            etaMinutes=None,
        )
        res_dry = brain.infer_single_sample(self.bundle, dry_decoy)
        for p in brain.BURSA_PHENOMENON_IDS:
            self.assertLess(res_dry[p]["probability"], 0.25, f"Dry decoy leaked on {p}")


def _make_png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _apply_png_filter(
    raw_rows: list[bytes],
    bpp: int,
    filter_types: list[int],
) -> bytes:
    out = bytearray()
    stride = len(raw_rows[0])
    for y, row in enumerate(raw_rows):
        ftype = filter_types[y % len(filter_types)]
        out.append(ftype)
        prev = raw_rows[y - 1] if y > 0 else bytes(stride)
        for x in range(stride):
            raw_val = row[x]
            left = row[x - bpp] if x >= bpp else 0
            up = prev[x] if y > 0 else 0
            up_left = prev[x - bpp] if (y > 0 and x >= bpp) else 0
            if ftype == 0:
                filt = raw_val
            elif ftype == 1:
                filt = (raw_val - left) & 0xFF
            elif ftype == 2:
                filt = (raw_val - up) & 0xFF
            elif ftype == 3:
                filt = (raw_val - ((left + up) >> 1)) & 0xFF
            elif ftype == 4:
                filt = (raw_val - rdp._paeth_predictor(left, up, up_left)) & 0xFF
            else:
                raise ValueError(f"Unsupported PNG filter {ftype}")
            out.append(filt)
    return bytes(out)


def _encode_test_png(
    width: int,
    height: int,
    color_type: int,
    raw_rows: list[bytes],
    filter_types: list[int],
    palette: bytes | None = None,
    trns: bytes | None = None,
) -> bytes:
    bpp_map = {2: 3, 3: 1, 4: 2, 6: 4}
    bpp = bpp_map[color_type]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    chunks = [b"\x89PNG\r\n\x1a\n", _make_png_chunk(b"IHDR", ihdr)]
    if palette is not None:
        chunks.append(_make_png_chunk(b"PLTE", palette))
    if trns is not None:
        chunks.append(_make_png_chunk(b"tRNS", trns))
    filtered = _apply_png_filter(raw_rows, bpp, filter_types)
    chunks.append(_make_png_chunk(b"IDAT", zlib.compress(filtered)))
    chunks.append(_make_png_chunk(b"IEND", b""))
    return b"".join(chunks)


class BursaBrainRealDataOfflineTests(unittest.TestCase):
    def test_iem_asos_unit_conversions_and_tr16_ltbr_isolation(self) -> None:
        self.assertEqual(rdp.ALLOWED_IEM_STATION, "LTBR")

        csv_fixture = "\n".join(
            [
                "station,valid,tmpf,dwpf,relh,drct,sknt,p01i,alti,mslp,gust,wxcodes,metar,snowdepth",
                "LTBR,2026-01-15 12:00,50.0,32.0,M,270,10.0,1.0,29.92,M,20.0,RA,LTBR METAR 1,M",
                "LTBR,2026-01-15 12:30,41.0,M,80.0,315,5.0,T,30.00,1016.4,M,M,LTBR METAR 2,M",
                "LTBR,2026-01-15 13:00,33.8,30.2,M,350,12.0,0.0001,29.53,M,M,-SN,LTBR METAR 3,2.0",
                "LTBG,2026-01-15 12:00,45.0,35.0,70.0,180,15.0,0.5,29.90,1012.0,25.0,+RA,LTBG METAR,M",
                "LTFJ,2026-01-15 12:00,48.0,36.0,65.0,200,14.0,0.2,29.95,1014.0,22.0,RA,LTFJ METAR,M",
            ]
        )

        # Reject any non-LTBR station request for TR-16
        with self.assertRaises(ValueError):
            rdp.parse_iem_asos_csv(csv_fixture, station="LTBG")
        with self.assertRaises(ValueError):
            rdp.parse_iem_asos_csv(csv_fixture, station="LTFJ")

        # Mixed CSV must strictly isolate LTBR and drop LTBG/LTFJ rows
        rows = rdp.parse_iem_asos_csv(csv_fixture, station="LTBR")
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(r["station"] == "LTBR" for r in rows))

        # Row 0: tmpf=50->10C, dwpf=32->0C, sknt=10->18.52km/h, gust=20->37.04km/h, p01i=1.0->25.4mm/h, alti=29.92->1013.21hPa
        r0 = rows[0]
        self.assertAlmostEqual(r0["temp2mC"], 10.0, places=3)
        self.assertAlmostEqual(r0["dewPointC"], 0.0, places=3)
        self.assertAlmostEqual(r0["windSpeedKmh"], 18.52, places=2)
        self.assertAlmostEqual(r0["windGustKmh"], 37.04, places=2)
        self.assertAlmostEqual(r0["precipMmHr"], 25.4, places=3)
        self.assertAlmostEqual(r0["pressureMslHpa"], 29.92 * 33.8638866667, places=1)
        self.assertEqual(r0["wxcodes"], "RA")

        # Row 1: p01i='T' -> 0.00254, mslp=1016.4 preferred over alti, gust='M' -> windSpeedKmh, wxcodes='M' -> ''
        r1 = rows[1]
        self.assertAlmostEqual(r1["temp2mC"], 5.0, places=3)
        self.assertAlmostEqual(r1["precipMmHr"], 0.00254, places=5)
        self.assertAlmostEqual(r1["pressureMslHpa"], 1016.4, places=2)
        self.assertAlmostEqual(r1["windGustKmh"], r1["windSpeedKmh"], places=2)
        self.assertEqual(r1["wxcodes"], "")

        # Row 2: p01i='0.0001' -> 0.00254, snowdepth=2.0 in -> 5.1 cm
        r2 = rows[2]
        self.assertAlmostEqual(r2["temp2mC"], 1.0, places=3)
        self.assertAlmostEqual(r2["dewPointC"], -1.0, places=3)
        self.assertAlmostEqual(r2["precipMmHr"], 0.00254, places=5)
        self.assertAlmostEqual(r2["snowdepthCm"], 5.1, places=1)
        self.assertEqual(r2["wxcodes"], "-SN")

    def test_snapshots_utc_shift_and_strictly_causal_backward_windows(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_root = Path(tmpdir)
            bench_dir = tmp_root / ".cache" / "bursa-benchmark-v45"
            data_dir = tmp_root / ".data" / "bursa-tr16"
            bench_dir.mkdir(parents=True, exist_ok=True)
            data_dir.mkdir(parents=True, exist_ok=True)

            # Meteostat 17116 hourly fixture: [date,hour,temp,dwpt,rhum,prcp,snow,wdir,wspd,wpgt,pres,tsun,coco]
            # Includes a future spike at 13:00 UTC that MUST NOT leak into 12:00 UTC
            ms_lines = [
                "2026-01-15,09,8.0,5.0,81,10.0,0.0,20,12.0,20.0,1020.0,0,7",
                "2026-01-15,10,9.0,6.0,82,3.0,0.0,20,14.0,22.0,1018.0,0,7",
                "2026-01-15,11,10.0,7.0,82,2.0,0.0,20,15.0,24.0,1017.0,0,7",
                "2026-01-15,12,12.0,9.0,82,0.5,0.0,20,16.0,26.0,1016.0,0,7",
                "2026-01-15,13,11.0,8.0,82,99.0,0.0,20,45.0,80.0,950.0,0,9",
            ]
            (bench_dir / "meteostat_17116_2026.csv").write_text("\n".join(ms_lines) + "\n", encoding="utf-8")

            # snapshots.json in Europe/Istanbul (UTC+3 = 10800s): 15:00 local == 12:00 UTC
            snapshots_payload = {
                "version": 5,
                "weather": {
                    "TR-16::bursa-tr": {
                        "bundle": {
                            "utcOffsetSeconds": 10800,
                            "hourly": [
                                {
                                    "time": "2026-01-15T15:00",
                                    "cape": 420.0,
                                    "cin": -15.0,
                                    "liftedIndex": -2.5,
                                    "freezingLevelM": 1950.0,
                                    "meltingEnergyJkg": 180.0,
                                    "lpiJkg": 1.8,
                                    "temp850hPa": 3.0,
                                    "elevationSnowBands": [],
                                }
                            ],
                        }
                    }
                },
            }
            (data_dir / "snapshots.json").write_text(json.dumps(snapshots_payload), encoding="utf-8")

            snap_idx = rdp.parse_snapshots_utc_index(data_dir / "snapshots.json")
            expected_utc_ep = int(dt.datetime(2026, 1, 15, 12, 0, tzinfo=dt.timezone.utc).timestamp())
            self.assertIn(expected_utc_ep, snap_idx)
            self.assertEqual(snap_idx[expected_utc_ep]["utc_iso"], "2026-01-15T12:00:00Z")
            self.assertAlmostEqual(snap_idx[expected_utc_ep]["capeJkg"], 420.0, places=3)

            X_real, Y_real, meta_real, counts = rdp.ingest_all_real_sources(tmp_root, allow_network=False)
            self.assertEqual(counts["meteostat_17116"], 5)
            self.assertEqual(X_real.shape, (5, 40))
            self.assertEqual(Y_real.shape, (5, 7))

            row_12_idx = next(
                i for i, m in enumerate(meta_real) if m["timestamp_epoch_s"] == expected_utc_ep
            )
            x12 = X_real[row_12_idx]
            # Causal windows at t=12:00:
            # pressureDelta3hHpa (idx 8) = p(12) - p(09) = 1016 - 1020 = -4.0 (NOT polluted by future p(13)=950)
            self.assertAlmostEqual(float(x12[8]), -4.0, places=3)
            # precipMmHr (idx 9) = 0.5
            self.assertAlmostEqual(float(x12[9]), 0.5, places=3)
            # precip3hAccumMm (idx 10) = sum([10:00, 11:00, 12:00]) = 3.0 + 2.0 + 0.5 = 5.5 (excludes t-3h & future)
            self.assertAlmostEqual(float(x12[10]), 5.5, places=3)
            # precip24hAccumMm (idx 11) = 10.0 + 3.0 + 2.0 + 0.5 = 15.5 (excludes future 99.0)
            self.assertAlmostEqual(float(x12[11]), 15.5, places=3)
            # Shifted snapshot CAPE (idx 16) attached to 12:00 UTC row
            self.assertAlmostEqual(float(x12[16]), 420.0, places=2)

    def test_local_real_caches_offline_ingestion_if_present(self) -> None:
        bench_dir = REPO_ROOT / ".cache" / "bursa-benchmark-v45"
        data_dir = REPO_ROOT / ".data" / "bursa-tr16"
        if not bench_dir.exists() or not data_dir.exists():
            self.skipTest("Local .cache/bursa-benchmark-v45 or .data/bursa-tr16 not present")

        snap_idx = rdp.parse_snapshots_utc_index(data_dir / "snapshots.json")
        self.assertGreater(len(snap_idx), 0)
        ledger = json.loads((data_dir / "ledger.json").read_text(encoding="utf-8"))
        self.assertEqual(len(ledger.get("stations", {})), 16)

        X_real, Y_real, meta_real, counts = rdp.ingest_all_real_sources(REPO_ROOT, allow_network=False)
        self.assertGreater(counts["meteostat_17116"], 0)
        self.assertGreater(counts["meteostat_LTBR0"], 0)
        self.assertGreater(counts["mgm_ledger_16"], 0)
        self.assertEqual(X_real.shape[0], len(meta_real))
        self.assertEqual(X_real.shape[1], 40)
        self.assertEqual(Y_real.shape[1], 7)
        self.assertTrue(np.all(np.isfinite(X_real)))
        self.assertTrue(np.all(np.isfinite(Y_real)))

    def test_rainviewer_png_decoder_scheme2_lut_speckle_and_projection(self) -> None:
        w, h = 6, 5
        # Expected RGBA image for color types 6 and 2 (filters 0..4 across 5 rows)
        rgba_expected = np.zeros((h, w, 4), dtype=np.uint8)
        for y in range(h):
            for x in range(w):
                rgba_expected[y, x] = [(x * 41 + y * 17) & 0xFF, (y * 53 + x * 13) & 0xFF, (x * 29 + y * 31) & 0xFF, 200]

        # Color type 6 (RGBA) with all 5 filters (0, 1, 2, 3, 4)
        png_ct6 = _encode_test_png(
            w, h, 6, [rgba_expected[y].tobytes() for y in range(h)], [0, 1, 2, 3, 4]
        )
        dec6 = rdp.decode_png_buffer_to_rgba(png_ct6)
        self.assertIsNotNone(dec6)
        assert dec6 is not None
        self.assertEqual((dec6[0], dec6[1]), (w, h))
        np.testing.assert_array_equal(dec6[2], rgba_expected)

        # Color type 2 (RGB -> alpha=255) with all 5 filters
        rgb_expected = rgba_expected.copy()
        rgb_expected[:, :, 3] = 255
        png_ct2 = _encode_test_png(
            w, h, 2, [rgb_expected[y, :, :3].tobytes() for y in range(h)], [4, 3, 2, 1, 0]
        )
        dec2 = rdp.decode_png_buffer_to_rgba(png_ct2)
        self.assertIsNotNone(dec2)
        assert dec2 is not None
        np.testing.assert_array_equal(dec2[2], rgb_expected)

        # Color type 4 (Gray+Alpha) with all 5 filters
        ga_src = np.zeros((h, w, 2), dtype=np.uint8)
        ga_expected = np.zeros((h, w, 4), dtype=np.uint8)
        for y in range(h):
            for x in range(w):
                lum = (x * 37 + y * 23) & 0xFF
                alp = (100 + x * 20 + y * 7) & 0xFF
                ga_src[y, x] = [lum, alp]
                ga_expected[y, x] = [lum, lum, lum, alp]
        png_ct4 = _encode_test_png(
            w, h, 4, [ga_src[y].tobytes() for y in range(h)], [1, 2, 3, 4, 0]
        )
        dec4 = rdp.decode_png_buffer_to_rgba(png_ct4)
        self.assertIsNotNone(dec4)
        assert dec4 is not None
        np.testing.assert_array_equal(dec4[2], ga_expected)

        # Color type 3 (Indexed PLTE + tRNS) with all 5 filters
        palette = bytes([136, 218, 254, 56, 189, 248, 250, 204, 21, 249, 115, 22])
        trns = bytes([0, 255, 180, 255])
        idx_grid = np.array([[((x + y) % 4) for x in range(w)] for y in range(h)], dtype=np.uint8)
        ct3_expected = np.zeros((h, w, 4), dtype=np.uint8)
        for y in range(h):
            for x in range(w):
                pi = int(idx_grid[y, x])
                ct3_expected[y, x] = [palette[pi * 3], palette[pi * 3 + 1], palette[pi * 3 + 2], trns[pi]]
        png_ct3 = _encode_test_png(
            w, h, 3, [idx_grid[y].tobytes() for y in range(h)], [2, 4, 0, 1, 3], palette=palette, trns=trns
        )
        dec3 = rdp.decode_png_buffer_to_rgba(png_ct3)
        self.assertIsNotNone(dec3)
        assert dec3 is not None
        np.testing.assert_array_equal(dec3[2], ct3_expected)

        # RGB555_DBZ_LUT & Scheme 2 decoding checks
        self.assertEqual(len(rdp.RGB555_DBZ_LUT), 32768)
        for r, g, b, expected_dbz in rdp.RAINVIEWER_DBZ_ANCHORS:
            exact = rdp.project_rgb_to_scheme2_dbz(r, g, b, 255)
            fast = rdp.rgba_pixel_to_scheme2_dbz_fast(r, g, b, 255)
            self.assertAlmostEqual(exact, expected_dbz, places=3)
            self.assertLessEqual(abs(fast - expected_dbz), 1.5)
        self.assertEqual(rdp.rgba_pixel_to_scheme2_dbz_fast(128, 128, 128, 255), 0.0)
        self.assertEqual(rdp.rgba_pixel_to_scheme2_dbz_fast(210, 195, 195, 255), 0.0)
        self.assertEqual(rdp.rgba_pixel_to_scheme2_dbz_fast(250, 204, 21, 10), 0.0)
        half_alpha = rdp.rgba_pixel_to_scheme2_dbz_fast(250, 204, 21, 58)
        full_alpha = rdp.rgba_pixel_to_scheme2_dbz_fast(250, 204, 21, 255)
        self.assertAlmostEqual(half_alpha / full_alpha, 0.75 + 0.25 * ((58 - 20) / 76), places=4)

        # isGrayscaleErrorTile rejection vs genuine echo tile
        gray_tile = np.full((32, 32, 4), [145, 145, 145, 255], dtype=np.uint8)
        self.assertTrue(rdp.is_grayscale_error_tile(gray_tile))
        echo_tile = np.zeros((32, 32, 4), dtype=np.uint8)
        echo_tile[:16, :16] = [56, 189, 248, 255]
        self.assertFalse(rdp.is_grayscale_error_tile(echo_tile))

        # 8-neighbor >= 40 dBZ speckle guard
        speckle_rgba = np.zeros((16, 16, 4), dtype=np.uint8)
        speckle_rgba[4, 4] = [249, 115, 22, 255]    # Isolated ~42.5 dBZ pixel -> MUST zero
        speckle_rgba[10, 10] = [249, 115, 22, 255]  # Supported ~42.5 dBZ pixel -> MUST keep
        speckle_rgba[10, 11] = [136, 218, 254, 255] # Neighbor >= 10 dBZ
        dbz_grid = rdp.tile_to_dbz_grid(speckle_rgba)
        self.assertEqual(float(dbz_grid[4, 4]), 0.0)
        self.assertGreaterEqual(float(dbz_grid[10, 10]), 40.0)

        # Web Mercator LatLon -> 1024x1024 projection bounds for all 22 Bursa points on both quads
        quad_dek = rdp.select_bursa_2x2_radar_tile_quad(30.0)
        quad_lodos = rdp.select_bursa_2x2_radar_tile_quad(210.0)
        self.assertEqual(quad_dek["sector"], "NORTHERLY_DEK")
        self.assertEqual((quad_dek["originTx"], quad_dek["originTy"]), (73, 47))
        self.assertEqual(quad_lodos["sector"], "SOUTHERLY_LODOS")
        self.assertEqual((quad_lodos["originTx"], quad_lodos["originTy"]), (73, 48))

        for pt in rdp.BURSA_22_POINTS:
            for q in (quad_dek, quad_lodos):
                proj = rdp.project_point_to_2x2_radar_grid(pt[4], pt[5], q["originTx"], q["originTy"])
                self.assertTrue(proj["inBounds"], f"{pt[0]} out of bounds for {q['sector']}")
                self.assertGreaterEqual(proj["px"], 0)
                self.assertLess(proj["px"], 1024)
                self.assertGreaterEqual(proj["py"], 0)
                self.assertLess(proj["py"], 1024)

    def test_validate_dataset_passes_and_rejects_corruptions(self) -> None:
        # Validate cached real bundle if present on disk
        bundle_path = CACHE_REAL_DIR / "bursa_real_bundle.npz"
        if bundle_path.exists():
            X_c, Y_c, meta_c, _ = rdp.load_cached_bundle(REPO_ROOT)
            summary_c = rdp.validate_dataset(X_c, Y_c, meta_c)
            self.assertTrue(summary_c["ok"])

        X, Y, meta_rows = rdp.generate_combination_matrix(n_samples=6000, seed=20261210)
        split_flags = rdp.assign_purged_3way_splits(meta_rows, purge_buffer_s=86400, seed=20261210)
        meta = {
            "provenance_ids": np.full(X.shape[0], rdp.PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"], dtype=np.int8),
            "radar_provenance_ids": np.full(X.shape[0], rdp.RADAR_PROVENANCE_TO_ID["MATRIX_PHYSICS"], dtype=np.int8),
            "timestamps_epoch_s": np.zeros(X.shape[0], dtype=np.int64),
            "point_indices": np.array([m["point_index"] for m in meta_rows], dtype=np.int16),
            "group_keys": np.array([m["group_key"] for m in meta_rows], dtype=str),
            "split_flags": split_flags,
        }
        summary = rdp.validate_dataset(X, Y, meta)
        self.assertTrue(summary["ok"])

        # 1. Injected NaN & Inf
        X_nan = X.copy()
        X_nan[0, 1] = np.nan
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_nan, Y, meta)

        X_inf = X.copy()
        X_inf[0, 1] = np.inf
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_inf, Y, meta)

        # 2. Out-of-range RH, dBZ, and windGust < windSpeed
        X_rh = X.copy()
        X_rh[0, 4] = 105.0
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_rh, Y, meta)

        X_dbz = X.copy()
        X_dbz[0, 13] = 80.0
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_dbz, Y, meta)

        X_gust = X.copy()
        X_gust[0, 5] = 40.0
        X_gust[0, 6] = 20.0
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_gust, Y, meta)

        # 3. Wrong sub-basin one-hot sum
        X_basin = X.copy()
        X_basin[0, 34:40] = 0.0
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X_basin, Y, meta)

        # 4. Dry-invariant label leak
        dry_rows = np.where((X[:, 9] < 0.05) & (X[:, 13] < 12.0) & (X[:, 33] == 0.0))[0]
        self.assertGreater(len(dry_rows), 0)
        Y_leak = Y.copy()
        Y_leak[int(dry_rows[0]), 0] = 1.0
        with self.assertRaises(ValueError):
            rdp.validate_dataset(X, Y_leak, meta)

    def test_three_way_multi_block_chronological_split_bilateral_purge(self) -> None:
        base_ep = int(dt.datetime(2025, 11, 1, 0, 0, tzinfo=dt.timezone.utc).timestamp())
        meta_rows: list[dict] = []
        # 120 days of hourly observations with 2 stations sharing each UTC hour groupKey
        for hr in range(120 * 24):
            ep = base_ep + hr * 3600
            gk = f"REAL_HR_{ep}"
            for pt_idx in (0, 11):
                meta_rows.append(
                    {
                        "provenance": "REAL_OBSERVATION",
                        "radar_provenance": "PHYSICAL_ZR_ZS_INVERSION",
                        "timestamp_epoch_s": ep,
                        "point_index": pt_idx,
                        "group_key": gk,
                    }
                )

        sp = rdp.assign_purged_3way_splits(meta_rows, purge_buffer_s=86400, seed=20261210)
        self.assertGreater(int(np.sum(sp == 0)), 0)
        self.assertGreater(int(np.sum(sp == 1)), 0)
        self.assertGreater(int(np.sum(sp == 2)), 0)
        self.assertGreater(int(np.sum(sp == -1)), 0)

        # Verify groupKey integrity & strict calibration vs test_val separation
        gk_to_splits: dict[str, set[int]] = {}
        split_epochs: dict[int, list[int]] = {0: [], 1: [], 2: []}
        for row, flag in zip(meta_rows, sp.tolist()):
            if flag == -1:
                continue
            gk_to_splits.setdefault(row["group_key"], set()).add(flag)
            split_epochs[flag].append(row["timestamp_epoch_s"])

        for gk, sset in gk_to_splits.items():
            self.assertEqual(len(sset), 1, f"Group {gk} leaked across splits {sset}")

        # Verify >= 24h (86400s) bilateral purge buffer between every pair of distinct splits
        for a_sp, b_sp in ((0, 1), (0, 2), (1, 2)):
            a_arr = np.sort(np.array(split_epochs[a_sp], dtype=np.int64))
            b_arr = np.sort(np.array(split_epochs[b_sp], dtype=np.int64))
            pos = np.searchsorted(b_arr, a_arr)
            gaps = []
            valid_r = pos < len(b_arr)
            if np.any(valid_r):
                gaps.append(int(np.min(np.abs(b_arr[pos[valid_r]] - a_arr[valid_r]))))
            valid_l = pos > 0
            if np.any(valid_l):
                gaps.append(int(np.min(np.abs(a_arr[valid_l] - b_arr[pos[valid_l] - 1]))))
            min_gap = min(gaps)
            self.assertGreaterEqual(
                min_gap,
                86400,
                f"Purge buffer violated between split {a_sp} and {b_sp}: {min_gap}s < 86400s",
            )

    def test_colab_notebook_sync_with_py_sources(self) -> None:
        nb_path = THIS_DIR / "bursa_brain_colab.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb.get("nbformat"), 4)
        self.assertGreaterEqual(len(nb.get("cells", [])), 6)
        self.assertEqual(nb.get("metadata", {}).get("accelerator"), "GPU")
        self.assertEqual(nb.get("metadata", {}).get("colab", {}).get("gpuType"), "T4")

        cells_by_id = {c.get("id"): "".join(c.get("source", [])) for c in nb["cells"]}
        self.assertIn("bursa-brain-standalone-pipeline", cells_by_id)
        self.assertIn("bursa-brain-standalone-trainer", cells_by_id)

        def extract_assigned_str(src_text: str, var_name: str) -> str:
            tree = ast.parse(src_text)
            for node in ast.walk(tree):
                if isinstance(node, ast.Assign):
                    for tgt in node.targets:
                        if isinstance(tgt, ast.Name) and tgt.id == var_name:
                            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                                return node.value.value
            raise AssertionError(f"Could not find string constant {var_name} in notebook cell")

        nb_rdp_src = extract_assigned_str(cells_by_id["bursa-brain-standalone-pipeline"], "_RDP_SOURCE")
        nb_tr_src = extract_assigned_str(cells_by_id["bursa-brain-standalone-trainer"], "_TRAINER_SOURCE")

        disk_rdp_src = (THIS_DIR / "real_data_pipeline.py").read_text(encoding="utf-8")
        disk_tr_src = (THIS_DIR / "train_bursa_brain.py").read_text(encoding="utf-8")

        self.assertEqual(nb_rdp_src, disk_rdp_src, "Notebook _RDP_SOURCE drifted from real_data_pipeline.py")
        self.assertEqual(nb_tr_src, disk_tr_src, "Notebook _TRAINER_SOURCE drifted from train_bursa_brain.py")

    def test_zero_sklearn_and_zero_banned_tokens_in_ml_bursa_brain(self) -> None:
        # Dynamically constructed patterns so this test file never embeds banned literals
        sk_mod = "".join(["sk", "learn"])
        sk_regex = re.compile(r"\b(?:import\s+" + sk_mod + r"|from\s+" + sk_mod + r")\b")
        era_tok = "".join(["er", "a5"])
        era_land_tok = "".join(["er", "a5", "_land"])
        arch_host_tok = r"\.".join(["archive-api", "open-meteo", "com"])
        banned_regex = re.compile(
            f"(?:{arch_host_tok}|{era_land_tok}|{era_tok})",
            re.IGNORECASE,
        )

        win_path_regex = re.compile(r"[A-Za-z]:\\\\Users\\\\")
        scanned = 0
        for p in sorted(THIS_DIR.iterdir()):
            if not p.is_file() or p.suffix not in (".py", ".ipynb"):
                continue
            scanned += 1
            text = p.read_text(encoding="utf-8")
            self.assertIsNone(sk_regex.search(text), f"Forbidden ML dependency import found in {p.name}")
            self.assertIsNone(banned_regex.search(text), f"AUD-03 banned token found in {p.name}")
            if p.suffix == ".ipynb":
                self.assertIsNone(win_path_regex.search(text), f"Hardcoded Windows path in {p.name}")
        self.assertGreaterEqual(scanned, 4)

    def test_candidate_weights_if_present(self) -> None:
        cand_path = CACHE_REAL_DIR / "candidate_weights.json"
        if not cand_path.exists():
            self.skipTest("No .cache/bursa-brain-real/candidate_weights.json present")

        cand_bundle = json.loads(cand_path.read_text(encoding="utf-8"))
        all_ok, probe_results = brain.run_scenario_and_invariant_gates(cand_bundle)
        self.assertTrue(all_ok, f"Candidate weights failed scenario/invariant gates: {probe_results}")

        # Verify fullMatrixValidationMetrics thresholds and honest realObservedValidationMetrics nullability
        mtx_per = cand_bundle["fullMatrixValidationMetrics"]["perPhenomenon"]
        for pid in brain.BURSA_PHENOMENON_IDS:
            m = mtx_per[pid]
            self.assertIsNotNone(m["rocAuc"])
            self.assertGreaterEqual(m["rocAuc"], 0.94)
            self.assertLessEqual(m["brierScore"], 0.08)
            self.assertLessEqual(m["ece10Bin"], 0.06)

        real_per = cand_bundle["realObservedValidationMetrics"]["perPhenomenon"]
        for pid in brain.BURSA_PHENOMENON_IDS:
            rm = real_per[pid]
            if rm["positiveCount"] == 0 or rm["negativeCount"] == 0:
                self.assertIsNone(rm["rocAuc"], f"Single-class {pid} must report rocAuc=None, not 1.0")
            else:
                self.assertIsNotNone(rm["rocAuc"])
                self.assertGreaterEqual(rm["rocAuc"], 0.90)
                self.assertLessEqual(rm["brierScore"], 0.08)

    def test_iem_p01i_missing_zero_wxcode_fusion_and_dt_min_growth(self) -> None:
        # 1. Direct dt_min causal growth check in compute_historical_zr_zs_radar
        dbz_30, _, growth_30, _, _ = rdp.compute_historical_zr_zs_radar(
            precip_mm_hr=0.8,
            wet_bulb_c=0.0,
            cape_jkg=10.0,
            steer_wind_kmh=15.0,
            prev_dbz=13.0,
            wx_code_str="SN",
            dt_min=30.0,
        )
        expected_raw_dbz = max(13.0, 10.0 * np.log10(75.0 * (0.8 ** 2.0)))
        expected_growth_30 = round((float(expected_raw_dbz) - 13.0) / 30.0, 4)
        self.assertAlmostEqual(growth_30, expected_growth_30, places=4)
        self.assertGreater(growth_30, 0.10)

        _, _, growth_stale, _, _ = rdp.compute_historical_zr_zs_radar(
            precip_mm_hr=0.8,
            wet_bulb_c=0.0,
            cape_jkg=10.0,
            steer_wind_kmh=15.0,
            prev_dbz=13.0,
            wx_code_str="SN",
            dt_min=150.0,
        )
        self.assertEqual(growth_stale, 0.0)

        # 2. Full offline IEM ingestion: p01i='M'/'0.00' + active wxcodes vs VCSH/BR + dt_min growth
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_root = Path(tmpdir)
            cache_dir = tmp_root / ".cache" / "bursa-brain-real"
            cache_dir.mkdir(parents=True, exist_ok=True)
            iem_csv = "\n".join(
                [
                    "station,valid,tmpf,dwpf,relh,drct,sknt,p01i,alti,mslp,gust,wxcodes,metar,snowdepth",
                    "LTBR,2026-01-15 11:00,42.8,33.8,M,220,6.0,M,29.92,1013.2,M,VCSH,LTBR VCSH,M",
                    "LTBR,2026-01-15 11:30,42.8,39.2,M,220,5.0,0.00,29.92,1013.2,M,BR,LTBR BR,M",
                    "LTBR,2026-01-15 12:00,68.0,60.8,M,250,10.0,M,29.85,1010.8,22.0,-TSRA,LTBR -TSRA,M",
                    "LTBR,2026-01-15 12:30,30.2,28.4,M,340,8.0,0.00,29.95,1014.2,M,-SHSN,LTBR -SHSN,M",
                    "LTBR,2026-01-15 13:00,33.8,32.0,M,340,8.0,M,29.96,1014.5,M,-SHRASN,LTBR -SHRASN,M",
                    "LTBR,2026-01-15 13:30,30.2,28.4,M,340,9.0,M,29.97,1014.8,M,SN,LTBR SN,M",
                    "LTBR,2026-01-15 16:30,33.8,32.0,M,340,8.0,M,29.98,1015.0,M,-SHRASN,LTBR GAP,M",
                ]
            )
            (cache_dir / "iem_asos_LTBR_2026-01-01_2026-06-30.csv").write_text(
                iem_csv + "\n", encoding="utf-8"
            )

            X_real, Y_real, meta_real, counts = rdp.ingest_all_real_sources(tmp_root, allow_network=False)
            self.assertEqual(counts["iem_asos_LTBR"], 7)
            self.assertEqual(X_real.shape, (7, 40))
            self.assertEqual(Y_real.shape, (7, 7))

            by_iso = {m["timestamp_iso"]: (X_real[i], Y_real[i]) for i, m in enumerate(meta_real)}

            # VCSH and BR without gauge/NWP must remain dry (precipMmHr < 0.05, Y == 0)
            for dry_ts in ("2026-01-15T11:00:00Z", "2026-01-15T11:30:00Z"):
                x_d, y_d = by_iso[dry_ts]
                self.assertLess(float(x_d[9]), 0.05)
                self.assertEqual(float(x_d[13]), 0.0)
                np.testing.assert_array_equal(y_d, np.zeros(7, dtype=np.float32))

            # -TSRA with p01i='M' -> non-dry precip (>= 0.8) & thunderstorm_lightning label == 1
            x_ts, y_ts = by_iso["2026-01-15T12:00:00Z"]
            self.assertGreaterEqual(float(x_ts[9]), 0.8)
            self.assertGreaterEqual(float(x_ts[13]), 13.0)
            self.assertEqual(float(y_ts[6]), 1.0)

            # -SHSN with p01i='0.00' -> non-dry precip (>= 0.25) & snow label == 1
            x_shsn, y_shsn = by_iso["2026-01-15T12:30:00Z"]
            self.assertGreaterEqual(float(x_shsn[9]), 0.25)
            self.assertEqual(float(y_shsn[0]), 1.0)

            # -SHRASN with p01i='M' -> non-dry precip (>= 0.25) & snow label == 1
            x_shrasn, y_shrasn = by_iso["2026-01-15T13:00:00Z"]
            self.assertGreaterEqual(float(x_shrasn[9]), 0.25)
            self.assertEqual(float(y_shrasn[0]), 1.0)

            # SN at 13:30 (30 min after 13:00 -SHRASN at 13.0 dBZ) verifies dt_min=30.0 growth
            x_sn, y_sn = by_iso["2026-01-15T13:30:00Z"]
            self.assertGreaterEqual(float(x_sn[9]), 0.8)
            self.assertEqual(float(y_sn[0]), 1.0)
            self.assertAlmostEqual(float(x_sn[14]), expected_growth_30, places=4)

            # > 120 min gap at 16:30 resets causal radar growth to 0.0
            x_gap, y_gap = by_iso["2026-01-15T16:30:00Z"]
            self.assertGreaterEqual(float(x_gap[9]), 0.25)
            self.assertEqual(float(y_gap[0]), 1.0)
            self.assertEqual(float(x_gap[14]), 0.0)

    def test_real_radar_evolution_uses_snapshots_and_convective_temp_rh(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_root = Path(tmpdir)
            real_cache_dir = tmp_root / ".cache" / "bursa-brain-real"
            rv_dir = real_cache_dir / "rainviewer_frames"
            data_dir = tmp_root / ".data" / "bursa-tr16"
            rv_dir.mkdir(parents=True, exist_ok=True)
            data_dir.mkdir(parents=True, exist_ok=True)

            t0 = int(dt.datetime(2026, 1, 15, 12, 0, tzinfo=dt.timezone.utc).timestamp())
            t1 = t0 + 600
            (rv_dir / "weather-maps.json").write_text(
                json.dumps(
                    {
                        "host": "https://tilecache.rainviewer.com",
                        "radar": {
                            "past": [
                                {"time": t0, "path": "/v2/radar/t0"},
                                {"time": t1, "path": "/v2/radar/t1"},
                            ]
                        },
                    }
                ),
                encoding="utf-8",
            )

            # Build minimal 512x512 colored Scheme 2 echo tile (non-grayscale) for core tile (74, 48)
            tile_size = 512
            row_bytes = bytes([56, 189, 248, 255]) * tile_size
            png_bytes = _encode_test_png(
                tile_size,
                tile_size,
                6,
                [row_bytes for _ in range(tile_size)],
                [0],
            )
            for ts in (t0, t1):
                (rv_dir / f"rv_{ts}_z7_74_48.png").write_bytes(png_bytes)

            # snapshots.json in UTC+3 (15:00 local == 12:00 UTC) with non-default temp2mC=21.4 & rhPct=54.0
            snapshots_payload = {
                "version": 5,
                "weather": {
                    "TR-16::bursa-tr": {
                        "bundle": {
                            "utcOffsetSeconds": 10800,
                            "hourly": [
                                {
                                    "time": "2026-01-15T15:00",
                                    "temperature": 21.4,
                                    "humidity": 54.0,
                                    "windSpeed": 18.0,
                                    "windDirection": 30.0,
                                    "cape": 150.0,
                                    "cin": -10.0,
                                    "liftedIndex": 1.0,
                                    "elevationSnowBands": [],
                                }
                            ],
                        }
                    }
                },
            }
            snap_path = data_dir / "snapshots.json"
            snap_path.write_text(json.dumps(snapshots_payload), encoding="utf-8")
            snap_idx = rdp.parse_snapshots_utc_index(snap_path)
            self.assertIn(t0, snap_idx)
            self.assertAlmostEqual(snap_idx[t0]["temp2mC"], 21.4, places=3)
            self.assertAlmostEqual(snap_idx[t0]["rhPct"], 54.0, places=3)

            # Case A: snapshots.json supplies base temp2mC & rhPct (not fallback 8.0 / 75.0)
            rx_snap, _, rmeta_snap = rdp._ingest_real_radar_evolution(
                real_cache_dir, conv_by_ep={}, snap_by_ep=snap_idx, allow_network=False
            )
            self.assertEqual(len(rx_snap), 22)
            self.assertTrue(all(m["provenance"] == "REAL_RADAR_EVOLUTION" for m in rmeta_snap))
            nilufer_idx = rdp.POINT_INDEX_BY_DISTRICT["nilufer"]  # elev=105m -> dz_km=0.005
            x_nil_snap = rx_snap[nilufer_idx]
            self.assertAlmostEqual(float(x_nil_snap[1]), 21.4 - 6.0 * 0.005, places=2)
            self.assertAlmostEqual(float(x_nil_snap[4]), 54.0 + 6.0 * 0.005, places=2)
            self.assertNotAlmostEqual(float(x_nil_snap[1]), 8.0, places=1)
            self.assertNotAlmostEqual(float(x_nil_snap[4]), 75.0, places=1)

            # Case B: openmeteo_convective cache supplies temperature_2m=-1.8 & relative_humidity_2m=91.0
            conv_payload = {
                "hourly": {
                    "time": ["2026-01-15T12:00"],
                    "temperature_2m": [-1.8],
                    "relative_humidity_2m": [91.0],
                    "wind_direction_700hPa": [30.0],
                    "cape": [25.0],
                }
            }
            (real_cache_dir / "openmeteo_convective_2026-01-15_2026-01-15.json").write_text(
                json.dumps(conv_payload), encoding="utf-8"
            )
            conv_by_ep = rdp._fetch_or_load_openmeteo_convective(
                real_cache_dir, [("2026-01-15", "2026-01-15")], allow_network=False
            )
            rx_conv, _, _ = rdp._ingest_real_radar_evolution(
                real_cache_dir, conv_by_ep=conv_by_ep, snap_by_ep={}, allow_network=False
            )
            self.assertEqual(len(rx_conv), 22)
            x_nil_conv = rx_conv[nilufer_idx]
            self.assertAlmostEqual(float(x_nil_conv[1]), -1.8 - 6.0 * 0.005, places=2)
            self.assertAlmostEqual(float(x_nil_conv[4]), 91.0 + 6.0 * 0.005, places=2)
            self.assertNotAlmostEqual(float(x_nil_conv[1]), 8.0, places=1)
            self.assertNotAlmostEqual(float(x_nil_conv[4]), 75.0, places=1)

    def test_flash_rain_implies_ext_rain_and_inegol_flash_burst_candidate_weights(self) -> None:
        # 1. Direct _label_matrix_sample check with td_spread in [5.0, 6.0]
        inegol_td52 = make_base_sample(
            pointId="bursa-inegol-tr",
            districtKey="inegol",
            nameTr="İnegöl",
            subBasin="EAST_YENISEHIR_INEGOL",
            elevationM=295.0,
            temp2mC=22.0,
            wetBulbC=18.2,
            dewPointC=16.8,  # td_spread = 5.2 in [5.0, 5.5)
            rhPct=72.0,
            windSpeedKmh=18.0,
            windGustKmh=48.0,
            precipMmHr=34.0,
            precip3hAccumMm=48.0,
            precip24hAccumMm=54.0,
            radarDbz=54.0,
            radarGrowthDbzPerMin=0.12,
            radarAdvectionSpeedKmh=12.0,
            capeJkg=1450.0,
            cinJkg=-15.0,
            liftedIndex=-4.8,
            kIndex=34.0,
            lpiJkg=5.2,
            bulkShear06Kt=28.0,
            temp850C=13.5,
            temp700C=-7.5,
            temp500C=-17.5,
            verticalVelocity700Ms=0.55,
            meltingEnergyJkg=540.0,
            etaMinutes=0,
        )
        flash_count = 0
        for seed in range(200):
            y = rdp._label_matrix_sample(inegol_td52, np.random.default_rng(seed))
            if y[5] == 1.0:
                flash_count += 1
                self.assertEqual(float(y[4]), 1.0, f"flash_rain_active=1 without ext_rain_active=1 at seed={seed}")
        self.assertGreater(flash_count, 100)

        inegol_td56 = dict(inegol_td52, dewPointC=16.4)  # td_spread = 5.6 in [5.0, 6.0]
        y_56 = rdp._label_matrix_sample(inegol_td56, np.random.default_rng(2026))
        self.assertEqual(float(y_56[4]), 1.0)
        if y_56[5] == 1.0:
            self.assertEqual(float(y_56[4]), 1.0)

        # Verify zero flash_extreme_rainfall=1 & extreme_rainfall=0 across generated combination matrix
        _, Y_mtx, _ = rdp.generate_combination_matrix(n_samples=6000, seed=20261210)
        flash_rows = Y_mtx[:, 5] == 1.0
        self.assertTrue(np.any(flash_rows))
        self.assertTrue(np.all(Y_mtx[flash_rows, 4] == 1.0))

        # 2. Candidate weights regression check for inegolFlashBurst (when present)
        cand_path = CACHE_REAL_DIR / "candidate_weights.json"
        if cand_path.exists():
            cand_bundle = json.loads(cand_path.read_text(encoding="utf-8"))
            inegol_flash_burst = make_base_sample(
                pointId="bursa-inegol-tr",
                districtKey="inegol",
                nameTr="İnegöl",
                subBasin="EAST_YENISEHIR_INEGOL",
                elevationM=295.0,
                temp2mC=22.0,
                wetBulbC=18.2,
                dewPointC=16.4,
                rhPct=72.0,
                windSpeedKmh=18.0,
                windGustKmh=48.0,
                precipMmHr=34.0,
                precip3hAccumMm=48.0,
                precip24hAccumMm=54.0,
                radarDbz=54.0,
                radarGrowthDbzPerMin=0.12,
                radarAdvectionSpeedKmh=12.0,
                capeJkg=1450.0,
                cinJkg=-15.0,
                liftedIndex=-4.8,
                kIndex=34.0,
                lpiJkg=5.2,
                bulkShear06Kt=28.0,
                temp850C=13.5,
                temp700C=2.5,
                temp500C=-17.5,
                verticalVelocity700Ms=0.55,
                meltingEnergyJkg=540.0,
                etaMinutes=0,
            )
            res = brain.infer_single_sample(cand_bundle, inegol_flash_burst)
            self.assertGreaterEqual(res["extreme_rainfall"]["probability"], 0.75)
            self.assertGreaterEqual(res["flash_extreme_rainfall"]["probability"], 0.75)
            self.assertGreaterEqual(res["thunderstorm_lightning"]["probability"], 0.75)


if __name__ == "__main__":
    unittest.main()
