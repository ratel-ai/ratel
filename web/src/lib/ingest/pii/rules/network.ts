import { ipv4, ipv6, luhn, vin } from "@/lib/ingest/pii/rules/checksums";
import {
  CHECKED,
  CONTEXT_ONLY,
  type PiiRule,
  SHAPED,
  secondGroup,
} from "@/lib/ingest/pii/rules/rule";

/** `version 1.2.3.4`: four numbers after a word for a version are not an address. */
const VERSION_BEFORE = /(?:version|versión|versione|ver\.?|release|build)\s*[:=]?\s*$/i;

/** `Chrome/137.0.0.0` in a user agent: the version of a product. */
const PRODUCT_BEFORE = /[A-Za-z]\/$/;

/** This machine, every machine, a netmask: an address of nobody. */
const NOT_A_HOST = /^(?:127\.|0\.0\.0\.0$|255\.)/;

export const NETWORK_RULES: readonly PiiRule[] = [
  {
    id: "IPV4",
    type: "IP_ADDRESS",
    re: /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)/g,
    validate: (match, at) =>
      ipv4(match) &&
      !NOT_A_HOST.test(match) &&
      !VERSION_BEFORE.test(at.text.slice(Math.max(0, at.index - 16), at.index)) &&
      !PRODUCT_BEFORE.test(at.text.slice(Math.max(0, at.index - 2), at.index)),
    digits: true,
    confidence: SHAPED,
  },
  {
    id: "IPV6",
    type: "IP_ADDRESS",
    // One group before `::` too (`fe80::1`): `ipv6` wants eight groups or `::`, so a time
    // (`10:30:00`) is not one.
    re: /(?<![\w:.])(?:[0-9A-Fa-f]{1,4}:){1,7}(?::?[0-9A-Fa-f]{1,4}){1,7}(?![\w:])|(?<![\w:.])::(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{1,4}(?![\w:])/g,
    validate: ipv6,
    confidence: SHAPED,
  },
  {
    id: "MAC_ADDRESS",
    type: "MAC_ADDRESS",
    re: /(?<![\w:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![\w:-])/g,
    confidence: SHAPED,
  },
  {
    id: "GEO_COORDINATES",
    type: "GEO_COORDINATES",
    re: /(?<![\w.])[-+]?(?:[1-8]?\d)\.\d{4,}\s*,\s*[-+]?(?:1[0-7]\d|[1-9]?\d)\.\d{4,}(?![\w]|\.\d)/g,
    // Two decimals with a comma are also two scores or two weights: the words say which.
    context: [
      "lat*",
      "lon*",
      "lng",
      "coord*",
      "gps",
      "geo*",
      "location",
      "position",
      "ubicación",
      "posizione",
      "standort",
    ],
    needs: "always",
    digits: true,
    confidence: CONTEXT_ONLY,
  },
  {
    // "lat 41.008240, lon 28.978359": each number has its own word.
    id: "GEO_LABELLED",
    type: "GEO_COORDINATES",
    re: /(\blat(?:itude)?["']?\s*[:=]?\s*)([-+]?\d{1,2}\.\d{3,}\s*[,;]?\s*(?:lon(?:gitude)?|lng)["']?\s*[:=]?\s*[-+]?\d{1,3}\.\d{3,})(?![\w]|\.\d)/gi,
    range: secondGroup,
    digits: true,
    confidence: SHAPED,
  },
];

export const DEVICE_RULES: readonly PiiRule[] = [
  {
    id: "IMEI",
    type: "IMEI",
    re: /(?<![\w-])\d{15}(?![\w-])/g,
    validate: luhn,
    context: ["imei"],
    needs: "unless-strict",
    digits: true,
    confidence: CHECKED,
  },
  {
    id: "VIN",
    type: "VIN",
    re: /(?<![A-Za-z0-9])[A-HJ-NPR-Z0-9]{17}(?![A-Za-z0-9])/g,
    validate: vin,
    context: ["vin", "vehicle", "chassis", "fahrgestell*", "bastidor", "telaio"],
    needs: "unless-strict",
    digits: true,
    confidence: CHECKED,
  },
];
