import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { type AlertChartDeps, alertChartImage, renderChartPng } from "./chart";
import type { ChartFrame } from "./chart-scene";
import type { AlertNotice } from "./notifier";
import { alertFormQuery } from "./parse-rule";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const NOTICE: AlertNotice = {
  eventId: "e",
  kind: "fire",
  ruleId: "rule-1",
  ruleName: "Errors",
  projectId: "p",
  projectName: "Agent",
  query: alertFormQuery(formOf(metricQuery("error_rate", "rate"))),
  operator: "above",
  threshold: 0.5,
  windowMinutes: 15,
  value: 0.667,
  at: new Date("2026-11-24T10:00:00Z"),
  sentTo: [],
  incidentId: null,
};

test("a fired rule of the form is a PNG of its metric before the fire", async () => {
  const frames: ChartFrame[] = [];
  const image = await alertChartImage(NOTICE, {
    ...deps(),
    series: async (projectId, form, frame) => {
      assert.equal(projectId, "p");
      assert.equal(form.measures[0].measure, "error_rate");
      frames.push(frame);
      return [{ at: new Date("2026-11-24T09:00:00Z"), value: 0.2 }];
    },
  });
  assert.ok(image);
  assert.deepEqual([...image.png.subarray(0, 8)], PNG_MAGIC);
  // IHDR: the width and the height, drawn twice as dense as the scene.
  const header = Buffer.from(image.png.subarray(16, 24));
  assert.deepEqual([header.readUInt32BE(0), header.readUInt32BE(4)], [1440, 640]);
  assert.ok(image.png.length < 200_000, `${image.png.length} bytes`);
  assert.equal(image.filename, "alert-rule-1.png");
  assert.equal(image.title, "Error rate · last 90 minutes");
  assert.equal(
    image.altText,
    "Error rate over the last 90 minutes, with the threshold 50%. It fired at 66.7% at 10:00 UTC.",
  );
  assert.deepEqual(
    frames.map((frame) => [frame.since.toISOString(), frame.until.toISOString()]),
    [["2026-11-24T08:30:00.000Z", "2026-11-24T10:00:00.000Z"]],
  );
});

test("the text of the chart is drawn with the bundled font", () => {
  const svg = (text: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><rect width="100%" height="100%" fill="#fff"/><text x="4" y="28" font-family="Geist, sans-serif" font-size="20">${text}</text></svg>`;
  assert.notDeepEqual(renderChartPng(svg("Threshold 50%")), renderChartPng(svg("")));
});

test("no chart for a custom RQL rule or a recovery: the series is not read", async () => {
  let reads = 0;
  const counting: AlertChartDeps = {
    ...deps(),
    series: async () => {
      reads += 1;
      return [];
    },
  };
  assert.equal(
    await alertChartImage({ ...NOTICE, query: sqlWidgetQuery("select 1") }, counting),
    null,
  );
  assert.equal(await alertChartImage({ ...NOTICE, query: null }, counting), null);
  assert.equal(await alertChartImage({ ...NOTICE, kind: "recovery" }, counting), null);
  assert.equal(reads, 0);
});

test("a slow or failed read, or a failed render, gives no chart and never throws", async () => {
  const startedAt = Date.now();
  const slow = await alertChartImage(NOTICE, {
    ...deps(),
    timeoutMs: 50,
    series: () => new Promise(() => {}),
  });
  assert.equal(slow, null);
  assert.ok(Date.now() - startedAt < 1_000);
  assert.equal(await alertChartImage(NOTICE, { ...deps(), series: async () => null }), null);
  assert.equal(
    await alertChartImage(NOTICE, {
      ...deps(),
      series: async () => {
        throw new Error("db");
      },
    }),
    null,
  );
  assert.equal(
    await alertChartImage(NOTICE, {
      ...deps(),
      render: () => {
        throw new Error("render");
      },
    }),
    null,
  );
});

function deps(): AlertChartDeps {
  return { series: async () => [], render: renderChartPng, timeoutMs: 2_000 };
}
