"use client";

import { Check, Clapperboard, Film, Lightbulb, UsersRound } from "lucide-react";
import { filmProgress } from "@/lib/film/progress";
import type { FilmStep, SceneJob, StudioState } from "@/types/studio";

const sidebarStages = {
  setup: { title: "Create", detail: "Your story idea & style", icon: Lightbulb },
  script: { title: "Story & Cast", detail: "Review story and characters", icon: UsersRound },
  generate: { title: "Produce", detail: "Storyboards & videos", icon: Clapperboard },
  edit: { title: "Edit & Export", detail: "Trim, polish & download", icon: Film },
};

/** One navigation contract with shared studio sidebar and legacy top presentations. */
export function StageNavigation({ state, onSelect, presentation = "top" }: {
  state: StudioState; jobs: SceneJob[]; onSelect: (step: FilmStep) => void;
  presentation?: "top" | "sidebar";
}) {
  const progress = filmProgress(state);
  const sidebar = presentation === "sidebar";
  return <nav className={`story-progress${sidebar ? " setup-stage-navigation" : ""}`} aria-label="Production stages">
    <div className="story-progress-inner"><ol className="story-progress-stages">
      {progress.steps.map((step, index) => {
        const done = step.id !== progress.current && step.fraction === 1 && !step.invalidated;
        const item = sidebarStages[step.id];
        const Icon = item.icon;
        return <li key={step.id} className={`story-progress-stage ${step.id === progress.current ? "current" : ""} ${done ? "done" : ""}`}>
          <button type="button" disabled={!step.reachable} onClick={() => onSelect(step.id)} aria-current={step.id === progress.current ? "step" : undefined} aria-label={`${index + 1}. ${step.title}${done ? ", completed" : ""}`} title={step.invalidated ?? step.title}>
            <span className="story-stage-number">{done ? <Check size={16} /> : sidebar ? <Icon size={19} aria-hidden /> : index + 1}</span>
            <span className="story-stage-name">{sidebar ? item.title : step.title}{sidebar && <small>{item.detail}</small>}</span>
          </button>
        </li>;
      })}
    </ol>
      <div className="story-progress-track" role="progressbar" aria-label="Story completion" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
        <span className="story-progress-fill" style={{ width: `${progress.percent}%` }} />
      </div>
    </div>
  </nav>;
}
