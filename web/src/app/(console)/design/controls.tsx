"use client";

import { Badge, StatusDot, type Tone } from "@ratel/design-system/badge";
import { Button, IconButton } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { FilterBar, FilterChip, SearchInput } from "@ratel/design-system/filter-bar";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { SegmentedControl, Tabs } from "@ratel/design-system/tabs";
import { Plus, RefreshCw, Settings } from "lucide-react";
import { useState } from "react";
import { GallerySection, Specimen, State } from "./specimen";

const BUTTON_VARIANTS = ["primary", "secondary", "ghost", "outline", "danger"] as const;
const TONES: readonly Tone[] = ["neutral", "success", "warning", "danger", "info", "accent"];
type Window = "24h" | "7d" | "30d" | "90d";
const WINDOWS: readonly { value: Window; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
];
const MODELS = [
  { value: "sonnet", label: "Sonnet", group: "Anthropic" },
  { value: "haiku", label: "Haiku", group: "Anthropic" },
  { value: "local", label: "Local model", group: "Self-hosted", detail: "llama.cpp" },
];

/** Where one acts, where one writes and what is on: buttons, fields, selects, segments, switches and badges. */
export function ControlsGallery() {
  return (
    <GallerySection id="controls" title="Controls">
      <Buttons />
      <Fields />
      <Selects />
      <Filters />
      <Segments />
      <Toggles />
      <Badges />
    </GallerySection>
  );
}

function Buttons() {
  return (
    <Specimen name="Button">
      {BUTTON_VARIANTS.map((variant) => (
        <State key={variant} label={variant}>
          <Button variant={variant}>
            <Plus /> Add rule
          </Button>
        </State>
      ))}
      <State label="sm">
        <Button size="sm">Small</Button>
      </State>
      <State label="loading">
        <Button variant="primary" loading>
          Saving
        </Button>
      </State>
      <State label="disabled">
        <Button variant="primary" disabled>
          Disabled
        </Button>
      </State>
      <State label="IconButton">
        <div className="flex gap-1">
          <IconButton label="Refresh" icon={<RefreshCw />} />
          <IconButton label="Settings" icon={<Settings />} size="icon-sm" variant="secondary" />
        </div>
      </State>
    </Specimen>
  );
}

function Fields() {
  return (
    <>
      <Specimen name="Input">
        <State label="empty">
          <Input aria-label="Empty" placeholder="Search tools…" className="w-56" />
        </State>
        <State label="filled">
          <Input aria-label="Filled" defaultValue="search_docs" className="w-56" />
        </State>
        <State label="disabled">
          <Input aria-label="Disabled" defaultValue="Read only" disabled className="w-56" />
        </State>
        <State label="error">
          <Input aria-label="Error" aria-invalid defaultValue="not a url" className="w-56" />
        </State>
        <State label="Textarea">
          <Textarea aria-label="Textarea" placeholder="Describe the fix…" className="w-72" />
        </State>
      </Specimen>
      <Specimen name="Field">
        <Field label="Project name" description="Shown in the sidebar." className="w-64">
          {(control) => <Input {...control} defaultValue="Site Copilot" />}
        </Field>
        <Field label="Endpoint" error="Enter a URL that starts with https://." className="w-64">
          {(control) => <Input {...control} defaultValue="http://localhost" />}
        </Field>
      </Specimen>
    </>
  );
}

function Selects() {
  const [model, setModel] = useState("sonnet");
  return (
    <Specimen name="Select">
      <State label="chosen">
        <Select aria-label="Model" options={MODELS} value={model} onValueChange={setModel} />
      </State>
      <State label="placeholder">
        <Select aria-label="Model, none chosen" options={MODELS} placeholder="Pick a model…" />
      </State>
      <State label="disabled">
        <Select aria-label="Model, disabled" options={MODELS} defaultValue="haiku" disabled />
      </State>
    </Specimen>
  );
}

function Filters() {
  const [search, setSearch] = useState("");
  const [chips, setChips] = useState(["status: failed", "tool: search_docs"]);
  return (
    <Specimen name="FilterBar">
      <FilterBar
        className="w-full"
        search={
          <SearchInput value={search} onValueChange={setSearch} placeholder="Search turns…" />
        }
        chips={chips.map((chip) => {
          const [field = "", value = ""] = chip.split(": ");
          return (
            <FilterChip
              key={chip}
              field={field}
              value={value}
              onRemove={() => setChips((all) => all.filter((other) => other !== chip))}
            />
          );
        })}
        addFilter={
          <Button variant="ghost" size="sm">
            <Plus /> Filter
          </Button>
        }
        end={<span className="text-xs text-fg-subtle">1,204 turns</span>}
      />
    </Specimen>
  );
}

function Segments() {
  const [span, setSpan] = useState<Window>("7d");
  return (
    <>
      <Specimen name="Tabs">
        <Tabs
          className="w-full max-w-lg"
          defaultValue="overview"
          items={[
            { value: "overview", label: "Overview", content: <Note>Overview panel</Note> },
            { value: "spans", label: "Spans", content: <Note>Spans panel</Note> },
            { value: "logs", label: "Logs", content: <Note>Logs panel</Note> },
          ]}
        />
      </Specimen>
      <Specimen name="SegmentedControl">
        <State label="default">
          <SegmentedControl label="Window" options={WINDOWS} value={span} onValueChange={setSpan} />
        </State>
        <State label="one disabled">
          <SegmentedControl
            label="Window, one disabled"
            options={[...WINDOWS, { value: "90d", label: "90d", disabled: true }]}
            value={span}
            onValueChange={setSpan}
          />
        </State>
      </Specimen>
    </>
  );
}

function Toggles() {
  return (
    <>
      <Specimen name="Switch">
        <Switch label="On" defaultChecked />
        <Switch label="Off" />
        <Switch label="Disabled on" defaultChecked disabled />
        <Switch label="Disabled off" disabled />
      </Specimen>
      <Specimen name="Checkbox">
        <Checkbox label="Checked" defaultChecked />
        <Checkbox label="Unchecked" />
        <Checkbox label="Indeterminate" indeterminate />
        <Checkbox label="Disabled" defaultChecked disabled />
      </Specimen>
    </>
  );
}

function Badges() {
  return (
    <>
      <Specimen name="Badge">
        {TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </Specimen>
      <Specimen name="StatusDot">
        {TONES.filter((tone): tone is Exclude<Tone, "accent"> => tone !== "accent").map((tone) => (
          <StatusDot key={tone} tone={tone} label={tone} />
        ))}
      </Specimen>
    </>
  );
}

function Note({ children }: { children: string }) {
  return <p className="py-3 text-sm text-fg-muted">{children}</p>;
}
