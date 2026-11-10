"use client";

import { useEffect, useState } from "react";
import type { StorySetting } from "@/types/studio";

/** A device region is offered for confirmation, never treated as physical location. */
export function deviceRegionCountry(languages: readonly string[]) {
  for (const language of languages) {
    try {
      const region = new Intl.Locale(language).region;
      if (!region || !/^[A-Z]{2}$/.test(region)) continue;
      const name = new Intl.DisplayNames(["en"], { type: "region" }).of(region);
      if (name && name !== region) return name;
    } catch { /* Unsupported or incomplete locale: keep the manual choice. */ }
  }
  return "";
}

export function StorySettingChoice({ value, onChange }: { value: StorySetting; onChange: (value: StorySetting) => void }) {
  const [deviceCountry, setDeviceCountry] = useState("");
  useEffect(() => { setDeviceCountry(deviceRegionCountry(navigator.languages)); }, []);
  const field = (key: "country" | "place" | "surroundings" | "culture", label: string, placeholder: string, limit: number) =>
    <label className="block"><span className="text-sm font-medium">{label}</span>
      <input className="decision-input mt-2" aria-label={label} maxLength={limit} value={value[key] ?? ""} placeholder={placeholder}
        onChange={event => onChange({ ...value, [key]: event.target.value })} /></label>;
  return <div>
    <fieldset><legend className="sr-only">Story location preference</legend><div className="flex flex-wrap gap-2">
      <button type="button" className={`guest-pill ${value.mode === "open" ? "active" : ""}`} aria-pressed={value.mode === "open"} onClick={() => onChange({ mode: "open" })}>Let Omni choose</button>
      <button type="button" className={`guest-pill ${value.mode === "specific" ? "active" : ""}`} aria-pressed={value.mode === "specific"} onClick={() => onChange({ ...value, mode: "specific" })}>Choose a setting</button>
    </div></fieldset>
    <p className="film-help">{value.mode === "open" ? "Omni follows any places already in your story and can explore anywhere for details you leave open." : "Fill only what matters. You can set a different location for each scene later."}</p>
    {value.mode === "specific" ? <div className="mt-5 grid gap-5">
      {field("country", "Country (optional)", "Any country, or a fictional world", 100)}
      {deviceCountry ? <div><button type="button" className="film-text-button" onClick={() => onChange({ ...value, country: deviceCountry })}>Use device region: {deviceCountry}</button>
        <p className="film-help">Suggested from your device language settings. This may differ from where you live.</p></div> : null}
      {field("place", "City, region or place (optional)", "For example: Kyoto, a coastal village, a space station", 300)}
      {field("surroundings", "Surroundings (optional)", "For example: a modern campus beside a forest", 1000)}
      {field("culture", "Culture or local details (optional)", "Any traditions, everyday details or influences you want", 500)}
      <p className="film-help">These choices guide the story, scene suggestions, images and videos. They do not set a character's nationality or clothing.</p>
    </div> : null}
  </div>;
}
