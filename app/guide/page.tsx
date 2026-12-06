import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Clapperboard,
  Film,
  MessageSquare,
  Scissors,
} from "lucide-react";
import {
  CinematicVideo,
  MotionToggle,
  PublicMotion,
} from "@/components/public/cinematic-video";
import { PublicFooter, PublicHeader } from "@/components/public/public-shell";

const stages = [
  {
    number: "01",
    title: "Setup",
    icon: MessageSquare,
    description:
      "Start with a story idea or paste your original script. Set the creative preferences, characters, and production choices that matter to you.",
    detail: "Your original writing stays yours.",
  },
  {
    number: "02",
    title: "Script & Characters",
    icon: BookOpen,
    description:
      "Review and refine the story, run structural checks, request an optional semantic assessment, and shape the Character Bible and scene plan.",
    detail: "A scene can contain multiple independent cinematic shots.",
  },
  {
    number: "03",
    title: "Generate Video",
    icon: Clapperboard,
    description:
      "Prepare and review shot-specific storyboards, approve your choices, then generate video takes. Compare takes and inspect quality evidence.",
    detail: "Generation starts only when you choose a production action.",
  },
  {
    number: "04",
    title: "Edit & Export",
    icon: Scissors,
    description:
      "Add selected shots to the timeline, trim and arrange clips, relink media when needed, then review and export your film.",
    detail: "Timeline edits are non-destructive; original takes remain preserved.",
  },
];

export default function GuidePage() {
  return (
    <PublicMotion>
      <div className="public-site public-guide">
        <a className="public-skip" href="#guide-content">
          Skip to content
        </a>
        <PublicHeader />
        <main id="guide-content">
          <section className="public-guide-hero">
            <div className="public-guide-hero-media">
              <CinematicVideo film="emerald-world" priority />
              <div className="public-guide-hero-shade" />
              <div className="public-guide-hero-copy">
                <span className="public-eyebrow light">HOW OMNI-NARRATIVE WORKS</span>
                <h1>One story, from first idea to final cut.</h1>
                <p>
                  A guided filmmaking workspace that keeps your story and
                  creative decisions at the center.
                </p>
              </div>
              <MotionToggle compact />
            </div>
            <div className="public-guide-intro">
              <span className="public-eyebrow">YOUR CREATIVE WORKFLOW</span>
              <h2>Four connected stages. You stay in control.</h2>
              <p>
                Move between stages as your project develops. Your changes are
                saved with the workspace, and generation is always an explicit
                choice.
              </p>
            </div>
          </section>

          <ol className="public-guide-stages">
            {stages.map(({ number, title, icon: Icon, description, detail }) => (
              <li className="public-guide-stage" key={number}>
                <span className="public-guide-stage-number">{number}</span>
                <div className="public-guide-stage-icon" aria-hidden="true">
                  <Icon size={20} />
                </div>
                <h2>{title}</h2>
                <p>{description}</p>
                <small>{detail}</small>
              </li>
            ))}
          </ol>

          <section className="public-guide-note">
            <div>
              <MessageSquare size={20} aria-hidden />
              <h2>Ask Omni when you want a suggestion.</h2>
            </div>
            <p>
              Ask Omni can use your saved story and the selected scene or
              character to suggest a direction. Suggestions are optional:
              review them, choose one to apply, or keep your own version.
              Creating an image, video, or semantic story evaluation always
              requires a separate action.
            </p>
          </section>

          <section className="public-guide-cta">
            <div className="public-guide-cta-icon" aria-hidden="true">
              <Film size={22} />
            </div>
            <div>
              <h2>Ready to make a story of your own?</h2>
              <p>Begin with an idea, a scene, or a script you already love.</p>
            </div>
            <Link href="/#start-story" className="public-button public-button-lime">
              Start your story <ArrowRight size={16} aria-hidden />
            </Link>
          </section>
        </main>
        <PublicFooter />
      </div>
    </PublicMotion>
  );
}
