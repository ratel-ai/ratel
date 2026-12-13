import { StatRow } from "@ratel/design-system/stat-row";
import { TASK_COLOR_SLOTS } from "@ratel/design-system/task-colors";
import { GallerySection, Specimen, State } from "./specimen";

/** Written out whole so Tailwind sees each class. */
const CHART_SWATCHES = [
  { token: "chart-1", className: "bg-chart-1" },
  { token: "chart-2", className: "bg-chart-2" },
  { token: "chart-3", className: "bg-chart-3" },
  { token: "chart-4", className: "bg-chart-4" },
  { token: "chart-5", className: "bg-chart-5" },
  { token: "chart-6", className: "bg-chart-6" },
  { token: "chart-mark", className: "bg-chart-mark" },
  { token: "chart-mark-faint", className: "bg-chart-mark-faint" },
  { token: "chart-track", className: "bg-chart-track" },
] as const;

const SWATCH_CLASS = Object.fromEntries(CHART_SWATCHES.map((s) => [s.token, s.className]));

/** The numbers that drive a decision, and the palette of the charts beside them. */
export function NumbersGallery() {
  return (
    <GallerySection id="numbers" title="Numbers and charts">
      <Specimen name="StatRow">
        <div className="flex w-full flex-col gap-4">
          <StatRow
            stats={[
              {
                label: "Turns",
                value: "12,480",
                delta: { value: "+8%", direction: "up", good: true, label: "vs last week" },
                href: "#",
              },
              {
                label: "Failed turns",
                value: "3.2%",
                delta: { value: "+0.4 pt", direction: "up", good: false },
              },
              {
                label: "Median latency",
                value: "1.8 s",
                delta: { value: "0", direction: "flat", good: null },
              },
              { label: "Hallucinations", value: "Not measured", hint: "Turn on a model key." },
            ]}
          />
          <StatRow
            stats={[
              { label: "Tools", value: "42" },
              { label: "Skills", value: "7" },
            ]}
          />
        </div>
      </Specimen>
      <Specimen name="Chart palette">
        {CHART_SWATCHES.map((swatch) => (
          <State key={swatch.token} label={swatch.token}>
            <span className={`block h-10 w-16 rounded-md border border-line ${swatch.className}`} />
          </State>
        ))}
      </Specimen>
      <Specimen name="Task colors">
        {TASK_COLOR_SLOTS.map((slot, index) => (
          <State key={slot} label={`task ${index + 1}: ${slot}`}>
            <span className={`block h-10 w-16 rounded-md ${SWATCH_CLASS[slot]}`} />
          </State>
        ))}
        <State label="other tasks: neutral">
          <span className="block h-10 w-16 rounded-md bg-fg-subtle" />
        </State>
      </Specimen>
    </GallerySection>
  );
}
