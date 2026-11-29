import type { ProvinceCalibrationBundle } from "./index";

/**
 * ATMOS v5.0 — Wave 1C (FIZIK-05): Continental Plateau Donor EMOS Bundle for TR-75 Ardahan (1829 m)
 * Pure Eastern Anatolian high-plateau convex combination (zero Black Sea coastal contamination):
 *   0.60 * TR-36 (Kars, WMO 17098) + 0.25 * TR-25 (Erzurum, WMO 17096) + 0.15 * TR-04 (Agri, WMO 17099) = 1.00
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

export const PROVINCE_CALIBRATION_TR_75: ProvinceCalibrationBundle = deepFreezeBundle({
  "provinceCode": "TR-75",
  "provinceName": "Ardahan",
  "plateNumber": 75,
  "tier": "TIER_B_DONOR_ALARO",
  "calibrationTier": "TIER_B_DONOR_KALMAN",
  "wmoStationId": null,
  "stationLat": 41.1105,
  "stationLon": 42.7022,
  "stationElevationM": 1829,
  "trainedAtIso": "2026-11-29T00:00:00.000Z",
  "matchedHours2024_2025": 0,
  "alaroAnchorWeight0to72h": 0.24,
  "donorProvinces": [
    "TR-36",
    "TR-25",
    "TR-04"
  ],
  "donorStations": [
    {
      "provinceCode": "TR-36",
      "provinceName": "Kars",
      "wmoStationId": "17098",
      "weight": 0.6
    },
    {
      "provinceCode": "TR-25",
      "provinceName": "Erzurum",
      "wmoStationId": "17096",
      "weight": 0.25
    },
    {
      "provinceCode": "TR-04",
      "provinceName": "Ağrı",
      "wmoStationId": "17099",
      "weight": 0.15
    }
  ],
  "slices": {
    "DJF": {
      "short_0_72h": {
        "weights": {
          "ecmwfIfs": 0.064531,
          "ecmwfAifs": 0.279535,
          "icon": 0.194533,
          "ukmo": 0.02,
          "meteofrance": 0.089755,
          "gfs": 0.092836,
          "gem": 0.23881,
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
        "spreadBaseC2": 2.8012,
        "spreadScale": 0.9367,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.246069,
            "ecmwfAifs": 0.08312,
            "icon": 0.209048,
            "ukmo": 0.11712,
            "meteofrance": 0.15537,
            "gfs": 0.0717,
            "gem": 0.05713,
            "jma": 0.060443
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.3777,
          "logisticSlope": 6.0082,
          "wetFractionWeight": 3.4092,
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
          "ecmwfIfs": 0.074825,
          "ecmwfAifs": 0.385408,
          "icon": 0.134862,
          "ukmo": 0.040851,
          "meteofrance": 0.077545,
          "gfs": 0.083427,
          "gem": 0.183082,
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
        "spreadBaseC2": 2.7004,
        "spreadScale": 1.0306,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.318223,
            "ecmwfAifs": 0.224258,
            "icon": 0.130522,
            "ukmo": 0.106068,
            "meteofrance": 0.045113,
            "gfs": 0.070345,
            "gem": 0.056053,
            "jma": 0.049418
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.4593,
          "logisticSlope": 5.898,
          "wetFractionWeight": 3.3196,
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
          "ecmwfIfs": 0.193227,
          "ecmwfAifs": 0.057765,
          "icon": 0.274295,
          "ukmo": 0.168618,
          "meteofrance": 0.032326,
          "gfs": 0.074563,
          "gem": 0.179206,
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
        "spreadBaseC2": 1.2675,
        "spreadScale": 0.668,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.243482,
            "ecmwfAifs": 0.074994,
            "icon": 0.22112,
            "ukmo": 0.122001,
            "meteofrance": 0.155032,
            "gfs": 0.066448,
            "gem": 0.056782,
            "jma": 0.060141
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -3.3651,
          "logisticSlope": 2.8547,
          "wetFractionWeight": 2.8482,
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
          "ecmwfIfs": 0.225804,
          "ecmwfAifs": 0.159255,
          "icon": 0.210114,
          "ukmo": 0.142943,
          "meteofrance": 0.03763,
          "gfs": 0.057794,
          "gem": 0.14646,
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
        "spreadBaseC2": 1.2146,
        "spreadScale": 0.6909,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.321257,
            "ecmwfAifs": 0.206456,
            "icon": 0.140861,
            "ukmo": 0.112734,
            "meteofrance": 0.045151,
            "gfs": 0.066519,
            "gem": 0.056848,
            "jma": 0.050174
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -3.4353,
          "logisticSlope": 3.103,
          "wetFractionWeight": 2.7711,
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
          "ecmwfIfs": 0.091599,
          "ecmwfAifs": 0.049441,
          "icon": 0.190179,
          "ukmo": 0.284011,
          "meteofrance": 0.038766,
          "gfs": 0.141259,
          "gem": 0.184745,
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
        "spreadBaseC2": 1.1775,
        "spreadScale": 0.6002,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.249558,
            "ecmwfAifs": 0.075651,
            "icon": 0.211715,
            "ukmo": 0.130536,
            "meteofrance": 0.155894,
            "gfs": 0.063537,
            "gem": 0.054098,
            "jma": 0.059011
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -3.931,
          "logisticSlope": 2.7403,
          "wetFractionWeight": 2.7449,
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
          "ecmwfIfs": 0.239734,
          "ecmwfAifs": 0.109781,
          "icon": 0.159939,
          "ukmo": 0.196561,
          "meteofrance": 0.035164,
          "gfs": 0.097154,
          "gem": 0.141667,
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
        "spreadBaseC2": 1.1711,
        "spreadScale": 0.6135,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.327435,
            "ecmwfAifs": 0.207138,
            "icon": 0.134175,
            "ukmo": 0.11998,
            "meteofrance": 0.045151,
            "gfs": 0.063266,
            "gem": 0.053894,
            "jma": 0.048961
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.1042,
          "logisticSlope": 2.749,
          "wetFractionWeight": 3.0029,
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
          "ecmwfIfs": 0.087641,
          "ecmwfAifs": 0.02,
          "icon": 0.241714,
          "ukmo": 0.182668,
          "meteofrance": 0.02,
          "gfs": 0.025609,
          "gem": 0.402368,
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
        "spreadBaseC2": 1.6648,
        "spreadScale": 0.5966,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.252928,
            "ecmwfAifs": 0.07655,
            "icon": 0.213997,
            "ukmo": 0.118647,
            "meteofrance": 0.155484,
            "gfs": 0.066676,
            "gem": 0.057023,
            "jma": 0.058695
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.0724,
          "logisticSlope": 3.743,
          "wetFractionWeight": 2.5629,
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
          "ecmwfIfs": 0.184914,
          "ecmwfAifs": 0.112817,
          "icon": 0.20756,
          "ukmo": 0.162888,
          "meteofrance": 0.020183,
          "gfs": 0.022256,
          "gem": 0.269382,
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
        "spreadBaseC2": 1.2571,
        "spreadScale": 0.7969,
        "precip": {
          "weights": {
            "ecmwfIfs": 0.33086,
            "ecmwfAifs": 0.208863,
            "icon": 0.13514,
            "ukmo": 0.108703,
            "meteofrance": 0.045139,
            "gfs": 0.066169,
            "gem": 0.056588,
            "jma": 0.048538
          },
          "wetThresholdMmHr": 0.2,
          "logisticIntercept": -4.1682,
          "logisticSlope": 3.4429,
          "wetFractionWeight": 2.8802,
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
          "ecmwfIfs": 0.064531,
          "ecmwfAifs": 0.279535,
          "icon": 0.194533,
          "ukmo": 0.02,
          "meteofrance": 0.089755,
          "gfs": 0.092836,
          "gem": 0.23881,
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
        "spreadBaseC2": 2.8012,
        "spreadScale": 0.9367,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.069678,
          "ecmwfAifs": 0.332471,
          "icon": 0.164698,
          "ukmo": 0.030426,
          "meteofrance": 0.08365,
          "gfs": 0.088132,
          "gem": 0.210945,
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
        "spreadBaseC2": 2.7508,
        "spreadScale": 0.9837,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.074825,
          "ecmwfAifs": 0.385408,
          "icon": 0.134862,
          "ukmo": 0.040851,
          "meteofrance": 0.077545,
          "gfs": 0.083427,
          "gem": 0.183082,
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
        "spreadBaseC2": 2.7004,
        "spreadScale": 1.0306,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "MAM": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.193227,
          "ecmwfAifs": 0.057765,
          "icon": 0.274295,
          "ukmo": 0.168618,
          "meteofrance": 0.032326,
          "gfs": 0.074563,
          "gem": 0.179206,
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
        "spreadBaseC2": 1.2675,
        "spreadScale": 0.668,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.209515,
          "ecmwfAifs": 0.10851,
          "icon": 0.242204,
          "ukmo": 0.155781,
          "meteofrance": 0.034978,
          "gfs": 0.066179,
          "gem": 0.162833,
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
        "spreadBaseC2": 1.241,
        "spreadScale": 0.6794,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.225804,
          "ecmwfAifs": 0.159255,
          "icon": 0.210114,
          "ukmo": 0.142943,
          "meteofrance": 0.03763,
          "gfs": 0.057794,
          "gem": 0.14646,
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
        "spreadBaseC2": 1.2146,
        "spreadScale": 0.6909,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "JJA": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.091599,
          "ecmwfAifs": 0.049441,
          "icon": 0.190179,
          "ukmo": 0.284011,
          "meteofrance": 0.038766,
          "gfs": 0.141259,
          "gem": 0.184745,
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
        "spreadBaseC2": 1.1775,
        "spreadScale": 0.6002,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.165666,
          "ecmwfAifs": 0.079611,
          "icon": 0.175059,
          "ukmo": 0.240287,
          "meteofrance": 0.036965,
          "gfs": 0.119206,
          "gem": 0.163206,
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
        "spreadBaseC2": 1.1743,
        "spreadScale": 0.6068,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.239734,
          "ecmwfAifs": 0.109781,
          "icon": 0.159939,
          "ukmo": 0.196561,
          "meteofrance": 0.035164,
          "gfs": 0.097154,
          "gem": 0.141667,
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
        "spreadBaseC2": 1.1711,
        "spreadScale": 0.6135,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    },
    "SON": {
      "d0_1": {
        "weights": {
          "ecmwfIfs": 0.087641,
          "ecmwfAifs": 0.02,
          "icon": 0.241714,
          "ukmo": 0.182668,
          "meteofrance": 0.02,
          "gfs": 0.025609,
          "gem": 0.402368,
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
        "spreadBaseC2": 1.6648,
        "spreadScale": 0.5966,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d2_4": {
        "weights": {
          "ecmwfIfs": 0.136277,
          "ecmwfAifs": 0.066408,
          "icon": 0.224637,
          "ukmo": 0.172778,
          "meteofrance": 0.020091,
          "gfs": 0.023933,
          "gem": 0.335876,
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
        "spreadBaseC2": 1.461,
        "spreadScale": 0.6968,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      },
      "d5_7": {
        "weights": {
          "ecmwfIfs": 0.184914,
          "ecmwfAifs": 0.112817,
          "icon": 0.20756,
          "ukmo": 0.162888,
          "meteofrance": 0.020183,
          "gfs": 0.022256,
          "gem": 0.269382,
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
        "spreadBaseC2": 1.2571,
        "spreadScale": 0.7969,
        "cvMaeC": null,
        "cvRmseC": null,
        "sampleHours": 0
      }
    }
  },
  "precipitation": {
    "DJF": {
      "weights": {
        "ecmwfIfs": 0.246069,
        "ecmwfAifs": 0.08312,
        "icon": 0.209048,
        "ukmo": 0.11712,
        "meteofrance": 0.15537,
        "gfs": 0.0717,
        "gem": 0.05713,
        "jma": 0.060443
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0.14,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "MAM": {
      "weights": {
        "ecmwfIfs": 0.243482,
        "ecmwfAifs": 0.074994,
        "icon": 0.22112,
        "ukmo": 0.122001,
        "meteofrance": 0.155032,
        "gfs": 0.066448,
        "gem": 0.056782,
        "jma": 0.060141
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0.14,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "JJA": {
      "weights": {
        "ecmwfIfs": 0.249558,
        "ecmwfAifs": 0.075651,
        "icon": 0.211715,
        "ukmo": 0.130536,
        "meteofrance": 0.155894,
        "gfs": 0.063537,
        "gem": 0.054098,
        "jma": 0.059011
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0.14,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    },
    "SON": {
      "weights": {
        "ecmwfIfs": 0.252928,
        "ecmwfAifs": 0.07655,
        "icon": 0.213997,
        "ukmo": 0.118647,
        "meteofrance": 0.155484,
        "gfs": 0.066676,
        "gem": 0.057023,
        "jma": 0.058695
      },
      "wetThresholdMmHr": 0.2,
      "orographicAlpha": 0.14,
      "powerEta": 0.68,
      "alaroBlendWeight0To36h": 0.24
    }
  },
  "windWeights": {
    "ecmwfIfs": 0.212828,
    "ecmwfAifs": 0.070049,
    "icon": 0.262394,
    "ukmo": 0.16641,
    "meteofrance": 0.108966,
    "gfs": 0.101521,
    "gem": 0.038916,
    "jma": 0.038916
  },
  "pressureWeights": {
    "ecmwfIfs": 0.328143,
    "ecmwfAifs": 0.150643,
    "icon": 0.148523,
    "ukmo": 0.171936,
    "meteofrance": 0.079285,
    "gfs": 0.042184,
    "gem": 0.039643,
    "jma": 0.039643
  }
} as const);

export default PROVINCE_CALIBRATION_TR_75;
