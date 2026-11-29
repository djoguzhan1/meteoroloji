import type { ProvinceCalibrationBundle } from "./index";

/**
 * ATMOS v5.0 — Wave 1C (FIZIK-05): Continental Arid Trough Donor EMOS Bundle for TR-76 Igdir (856 m)
 * Pure Eastern Anatolian basin convex combination (zero Black Sea coastal or foreign station contamination):
 *   0.45 * TR-04 (Agri, WMO 17099) + 0.30 * TR-36 (Kars, WMO 17098) + 0.25 * TR-65 (Van, WMO 17170) = 1.00
 * Neutral rain-shadow basin floor orographicAlpha = 0 (~260 mm/yr Surmeli/Aras trough).
 */
function deepFreezeBundle<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreezeBundle(child);
    }
  }
  return value;
}

export const PROVINCE_CALIBRATION_TR_76: ProvinceCalibrationBundle = deepFreezeBundle({
  "provinceCode": "TR-76",
  "provinceName": "Iğdır",
  "plateNumber": 76,
  "tier": "TIER_B_DONOR_ALARO",
  "calibrationTier": "TIER_B_DONOR_KALMAN",
  "wmoStationId": null,
  "stationLat": 39.9237,
  "stationLon": 44.045,
  "stationElevationM": 856,
  "trainedAtIso": "2026-11-29T00:00:00.000Z",
  "matchedHours2024_2025": 0,
  "alaroAnchorWeight0to72h": 0.24,
  "donorProvinces": [
    "TR-04",
    "TR-36",
    "TR-65"
  ],
  "donorStations": [
    {
      "provinceCode": "TR-04",
      "provinceName": "Ağrı",
      "wmoStationId": "17099",
      "weight": 0.45
    },
    {
      "provinceCode": "TR-36",
      "provinceName": "Kars",
      "wmoStationId": "17098",
      "weight": 0.3
    },
    {
      "provinceCode": "TR-65",
      "provinceName": "Van",
      "wmoStationId": "17170",
      "weight": 0.25
    }
  ],
  "slices": {
    "DJF": {
      "short_0_72h": {
        "weights": {
          "ecmwfIfs": 0.164332,
          "ecmwfAifs": 0.35257,
          "icon": 0.02,
          "ukmo": 0.02,
          "meteofrance": 0.091973,
          "gfs": 0.097601,
          "gem": 0.22715,
          "jma": 0.026374
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 2.1107,
        "spreadScale": 0.5878,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.249671,
            "ecmwfAifs": 0.084447,
            "icon": 0.211989,
            "ukmo": 0.114089,
            "meteofrance": 0.157292,
            "gfs": 0.068505,
            "gem": 0.054838,
            "jma": 0.059169
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.2603,
          "logisticSlope": 5.5235,
          "wetFractionWeight": 3.6505,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      },
      "medium_73_240h": {
        "weights": {
          "ecmwfIfs": 0.208129,
          "ecmwfAifs": 0.387898,
          "icon": 0.031294,
          "ukmo": 0.035301,
          "meteofrance": 0.067567,
          "gfs": 0.085232,
          "gem": 0.156041,
          "jma": 0.028538
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 2.053,
        "spreadScale": 0.6197,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.322587,
            "ecmwfAifs": 0.22761,
            "icon": 0.132226,
            "ukmo": 0.10322,
            "meteofrance": 0.045137,
            "gfs": 0.067142,
            "gem": 0.053749,
            "jma": 0.048329
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.3058,
          "logisticSlope": 5.5351,
          "wetFractionWeight": 3.3439,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      }
    },
    "MAM": {
      "short_0_72h": {
        "weights": {
          "ecmwfIfs": 0.468661,
          "ecmwfAifs": 0.090106,
          "icon": 0.112144,
          "ukmo": 0.107364,
          "meteofrance": 0.02686,
          "gfs": 0.033863,
          "gem": 0.13612,
          "jma": 0.024882
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.8975,
        "spreadScale": 0.3022,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.244247,
            "ecmwfAifs": 0.075996,
            "icon": 0.223617,
            "ukmo": 0.119148,
            "meteofrance": 0.156185,
            "gfs": 0.064381,
            "gem": 0.057905,
            "jma": 0.058521
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -3.5367,
          "logisticSlope": 2.9915,
          "wetFractionWeight": 3.0559,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      },
      "medium_73_240h": {
        "weights": {
          "ecmwfIfs": 0.362791,
          "ecmwfAifs": 0.225091,
          "icon": 0.101618,
          "ukmo": 0.090315,
          "meteofrance": 0.022859,
          "gfs": 0.032781,
          "gem": 0.139615,
          "jma": 0.02493
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.8089,
        "spreadScale": 0.3022,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.322142,
            "ecmwfAifs": 0.209113,
            "icon": 0.142384,
            "ukmo": 0.110044,
            "meteofrance": 0.045165,
            "gfs": 0.064417,
            "gem": 0.057939,
            "jma": 0.048796
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -3.5816,
          "logisticSlope": 3.2827,
          "wetFractionWeight": 2.9083,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      }
    },
    "JJA": {
      "short_0_72h": {
        "weights": {
          "ecmwfIfs": 0.338288,
          "ecmwfAifs": 0.062757,
          "icon": 0.064521,
          "ukmo": 0.158414,
          "meteofrance": 0.050502,
          "gfs": 0.115409,
          "gem": 0.190109,
          "jma": 0.02
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.6278,
        "spreadScale": 0.3613,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.242371,
            "ecmwfAifs": 0.081744,
            "icon": 0.215483,
            "ukmo": 0.125416,
            "meteofrance": 0.160295,
            "gfs": 0.065847,
            "gem": 0.050911,
            "jma": 0.057933
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.2166,
          "logisticSlope": 3.222,
          "wetFractionWeight": 2.197,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      },
      "medium_73_240h": {
        "weights": {
          "ecmwfIfs": 0.3675,
          "ecmwfAifs": 0.121399,
          "icon": 0.101585,
          "ukmo": 0.119032,
          "meteofrance": 0.040626,
          "gfs": 0.086866,
          "gem": 0.142992,
          "jma": 0.02
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.6308,
        "spreadScale": 0.349,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.317006,
            "ecmwfAifs": 0.223081,
            "icon": 0.136071,
            "ukmo": 0.114872,
            "meteofrance": 0.045202,
            "gfs": 0.065344,
            "gem": 0.050521,
            "jma": 0.047903
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.3086,
          "logisticSlope": 3.3625,
          "wetFractionWeight": 2.245,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      }
    },
    "SON": {
      "short_0_72h": {
        "weights": {
          "ecmwfIfs": 0.348025,
          "ecmwfAifs": 0.039833,
          "icon": 0.117614,
          "ukmo": 0.065134,
          "meteofrance": 0.02,
          "gfs": 0.036828,
          "gem": 0.352566,
          "jma": 0.02
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.8494,
        "spreadScale": 0.4076,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.242008,
            "ecmwfAifs": 0.082688,
            "icon": 0.21934,
            "ukmo": 0.116494,
            "meteofrance": 0.157052,
            "gfs": 0.066759,
            "gem": 0.057017,
            "jma": 0.058642
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.0425,
          "logisticSlope": 4.1034,
          "wetFractionWeight": 2.8135,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      },
      "medium_73_240h": {
        "weights": {
          "ecmwfIfs": 0.355063,
          "ecmwfAifs": 0.128689,
          "icon": 0.12369,
          "ukmo": 0.081683,
          "meteofrance": 0.02,
          "gfs": 0.026769,
          "gem": 0.244106,
          "jma": 0.02
        },
        "intercept": 0,
        "betaDrivers": [
          0,
          0,
          0,
          0,
          0,
          0
        ],
        "maxResidualShiftC": 0,
        "spreadBaseC2": 1.7581,
        "spreadScale": 0.4232,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.315312,
            "ecmwfAifs": 0.224676,
            "icon": 0.137946,
            "ukmo": 0.106288,
            "meteofrance": 0.045151,
            "gfs": 0.065981,
            "gem": 0.056348,
            "jma": 0.048298
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.1206,
          "logisticSlope": 3.8614,
          "wetFractionWeight": 2.9999,
          "powerEta": 0.68,
          "rawBrier": null,
          "calibratedBrier": null
        },
        "verification": {
          "sampleHours": 0,
          "rawIfsMaeC": null,
          "rawIfsRmseC": null,
          "rawEqualMaeC": null,
          "rawEqualRmseC": null,
          "cvSimplexMaeC": null,
          "cvCalibratedMaeC": null,
          "cvCalibratedRmseC": null
        }
      }
    }
  },
  "temperature": {
    "DJF": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.164332,
          "ecmwfAifs": 0.35257,
          "icon": 0.02,
          "ukmo": 0.02,
          "meteofrance": 0.091973,
          "gfs": 0.097601,
          "gem": 0.22715,
          "jma": 0.026374
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 2.1107,
        "spreadScale": 0.5878,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.18623,
          "ecmwfAifs": 0.370234,
          "icon": 0.025647,
          "ukmo": 0.027651,
          "meteofrance": 0.07977,
          "gfs": 0.091417,
          "gem": 0.191595,
          "jma": 0.027456
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 2.0819,
        "spreadScale": 0.6037,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.208129,
          "ecmwfAifs": 0.387898,
          "icon": 0.031294,
          "ukmo": 0.035301,
          "meteofrance": 0.067567,
          "gfs": 0.085232,
          "gem": 0.156041,
          "jma": 0.028538
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 2.053,
        "spreadScale": 0.6197,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "MAM": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.468661,
          "ecmwfAifs": 0.090106,
          "icon": 0.112144,
          "ukmo": 0.107364,
          "meteofrance": 0.02686,
          "gfs": 0.033863,
          "gem": 0.13612,
          "jma": 0.024882
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.8975,
        "spreadScale": 0.3022,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.415725,
          "ecmwfAifs": 0.157598,
          "icon": 0.106881,
          "ukmo": 0.09884,
          "meteofrance": 0.024859,
          "gfs": 0.033323,
          "gem": 0.137868,
          "jma": 0.024906
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.8532,
        "spreadScale": 0.3022,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.362791,
          "ecmwfAifs": 0.225091,
          "icon": 0.101618,
          "ukmo": 0.090315,
          "meteofrance": 0.022859,
          "gfs": 0.032781,
          "gem": 0.139615,
          "jma": 0.02493
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.8089,
        "spreadScale": 0.3022,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "JJA": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.338288,
          "ecmwfAifs": 0.062757,
          "icon": 0.064521,
          "ukmo": 0.158414,
          "meteofrance": 0.050502,
          "gfs": 0.115409,
          "gem": 0.190109,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.6278,
        "spreadScale": 0.3613,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.352894,
          "ecmwfAifs": 0.092078,
          "icon": 0.083053,
          "ukmo": 0.138723,
          "meteofrance": 0.045564,
          "gfs": 0.101138,
          "gem": 0.16655,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.6293,
        "spreadScale": 0.3551,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.3675,
          "ecmwfAifs": 0.121399,
          "icon": 0.101585,
          "ukmo": 0.119032,
          "meteofrance": 0.040626,
          "gfs": 0.086866,
          "gem": 0.142992,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.6308,
        "spreadScale": 0.349,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "SON": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.348025,
          "ecmwfAifs": 0.039833,
          "icon": 0.117614,
          "ukmo": 0.065134,
          "meteofrance": 0.02,
          "gfs": 0.036828,
          "gem": 0.352566,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.8494,
        "spreadScale": 0.4076,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.351543,
          "ecmwfAifs": 0.084261,
          "icon": 0.120652,
          "ukmo": 0.073409,
          "meteofrance": 0.02,
          "gfs": 0.031799,
          "gem": 0.298336,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.8037,
        "spreadScale": 0.4154,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.355063,
          "ecmwfAifs": 0.128689,
          "icon": 0.12369,
          "ukmo": 0.081683,
          "meteofrance": 0.02,
          "gfs": 0.026769,
          "gem": 0.244106,
          "jma": 0.02
        },
        "interceptC": 0,
        "diurnalHarmonicsC": [
          0,
          0,
          0,
          0
        ],
        "driverBetasC": [
          0,
          0,
          0,
          0
        ],
        "spreadBaseC2": 1.7581,
        "spreadScale": 0.4232,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    }
  },
  "precipitation": {
    "DJF": {
      "weights": {
        "ecmwfIfs": 0.249671,
        "ecmwfAifs": 0.084447,
        "icon": 0.211989,
        "ukmo": 0.114089,
        "meteofrance": 0.157292,
        "gfs": 0.068505,
        "gem": 0.054838,
        "jma": 0.059169
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "MAM": {
      "weights": {
        "ecmwfIfs": 0.244247,
        "ecmwfAifs": 0.075996,
        "icon": 0.223617,
        "ukmo": 0.119148,
        "meteofrance": 0.156185,
        "gfs": 0.064381,
        "gem": 0.057905,
        "jma": 0.058521
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "JJA": {
      "weights": {
        "ecmwfIfs": 0.242371,
        "ecmwfAifs": 0.081744,
        "icon": 0.215483,
        "ukmo": 0.125416,
        "meteofrance": 0.160295,
        "gfs": 0.065847,
        "gem": 0.050911,
        "jma": 0.057933
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "SON": {
      "weights": {
        "ecmwfIfs": 0.242008,
        "ecmwfAifs": 0.082688,
        "icon": 0.21934,
        "ukmo": 0.116494,
        "meteofrance": 0.157052,
        "gfs": 0.066759,
        "gem": 0.057017,
        "jma": 0.058642
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    }
  },
  "windWeights": {
    "ecmwfIfs": 0.221121,
    "ecmwfAifs": 0.06997,
    "icon": 0.254198,
    "ukmo": 0.162871,
    "meteofrance": 0.108842,
    "gfs": 0.105254,
    "gem": 0.038872,
    "jma": 0.038872
  },
  "pressureWeights": {
    "ecmwfIfs": 0.332088,
    "ecmwfAifs": 0.148471,
    "icon": 0.157555,
    "ukmo": 0.163423,
    "meteofrance": 0.078143,
    "gfs": 0.042178,
    "gem": 0.039071,
    "jma": 0.039071
  }
} as const);

export default PROVINCE_CALIBRATION_TR_76;
