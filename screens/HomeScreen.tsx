"use client";

import { BookOpen, Clapperboard, Film, Plus, Sparkles } from "lucide-react";
import { CinematicVideo, PublicMotion } from "@/components/public/cinematic-video";
import { PublicFooter, PublicHeader } from "@/components/public/public-shell";
import { HeroSection } from "@/components/hero-section";
import { GuestWorkflow } from "@/components/public/guest-workflow";

const storyStarters = [
  {
    genre: "SCI-FI",
    title: "A message from tomorrow",
    idea: "A maintenance engineer on a remote lunar station receives a routine message dated ten years in the future, signed with her own name.",
  },
  {
    genre: "MYSTERY",
    title: "The room with no door",
    idea: "A museum archivist finds the same unfamiliar room drawn into the margins of three unrelated visitors' notebooks.",
  },
  {
    genre: "FANTASY",
    title: "The borrowed season",
    idea: "In a village where each family keeps one season, a young gardener discovers that spring has been quietly shared with someone far away.",
  },
  {
    genre: "DRAMA",
    title: "The last rehearsal",
    idea: "Two estranged siblings return to their childhood theatre to stage one final performance before it closes.",
  },
];

function chooseStarter(idea: string) {
  window.dispatchEvent(new CustomEvent("omni:home-prompt", { detail: idea }));
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
  document.getElementById("start-story")?.scrollIntoView({ behavior });
}

const questions = [
  [
    "No idea yet?",
    "Choose Guided and pick one of the starting points. You can rewrite any of it afterwards.",
  ],
  [
    "Can I bring a script or a character?",
    "Yes. Paste a script in Setup, and upload reference images for each character in Script & Characters.",
  ],
  [
    "Will my characters stay consistent?",
    "Lock each character's identity and approve references before production. Available checks are advisory; uncertain or unavailable evidence stays visible for manual review rather than triggering automatic rejection.",
  ],
  [
    "Can I edit before downloading?",
    "Trim, split, reorder and add titles, then export one merged MP4.",
  ],
  [
    "Which production language is supported?",
    "Omni-Narrative Engine currently supports English-language filmmaking.",
  ],
];

export default function HomeScreen() {
  return (
    <PublicMotion>
      <div className="public-site">
        <a className="public-skip" href="#main-story">
          Skip to content
        </a>
        <PublicHeader />
        <div id="main-story" tabIndex={-1}>
          <HeroSection />

          <section id="how-it-works" className="public-workflow public-section">
            <div className="public-section-heading">
              <div>
                <span className="public-eyebrow">
                  FROM FIRST IDEA TO FINAL CUT
                </span>
                <h2>
                  Make the film
                  <br />
                  you can picture.
                </h2>
              </div>
              <p>
                Four connected stages keep the creative decisions in your
                hands, from the first line to the finished timeline.
              </p>
            </div>
            <ol className="public-stage-grid">
              {[
                {
                  number: "01",
                  name: "Setup",
                  title: "Start with what you have.",
                  copy: "Begin with a rough idea or bring an original script. Set the creative direction, cast, and production preferences.",
                  icon: Sparkles,
                },
                {
                  number: "02",
                  name: "Script & Characters",
                  title: "Shape the story.",
                  copy: "Review the story and its quality, build a Character Bible, then organize scenes and plan independent cinematic shots.",
                  icon: BookOpen,
                },
                {
                  number: "03",
                  name: "Generate Video",
                  title: "Create each shot.",
                  copy: "Review storyboards, approve the ones you want, then generate and compare video takes scene by scene.",
                  icon: Clapperboard,
                },
                {
                  number: "04",
                  name: "Edit & Export",
                  title: "Finish your cut.",
                  copy: "Assemble selected shots on a non-destructive timeline, refine the edit, and export your film.",
                  icon: Film,
                },
              ].map(({ number, name, title, copy, icon: Icon }) => (
                <li className="public-stage-card" key={number}>
                  <div className="public-stage-card-top">
                    <span>{number} / {name}</span>
                    <span className="public-stage-icon"><Icon size={18} aria-hidden="true" /></span>
                  </div>
                  <h3>{title}</h3>
                  <p>{copy}</p>
                </li>
              ))}
            </ol>
            <a href="#start-story" className="public-stage-link">
              Start with your story <span aria-hidden="true">↓</span>
            </a>
          </section>

          <section id="start-story" className="public-start public-section">
            <div className="public-section-heading">
              <div>
                <span className="public-eyebrow">YOUR IDEA, YOUR NEXT STEP</span>
                <h2>Start anywhere.</h2>
              </div>
              <p>
                Try a story preview, or save your idea and continue in your
                account. Nothing is generated until you choose an action.
              </p>
            </div>
            <div className="public-workflow-grid">
              <GuestWorkflow embedded />
            </div>
          </section>

          <section id="possibilities" className="public-possibilities public-section">
            <div className="public-section-heading">
              <div>
                <span className="public-eyebrow">A PLACE TO BEGIN</span>
                <h2>Pick a spark. Make it yours.</h2>
              </div>
              <p>Each starting point is editable. Choosing one adds it to your draft.</p>
            </div>
            <div className="public-starter-grid">
              {storyStarters.map((starter) => (
                <button
                  type="button"
                  className="public-starter-card"
                  key={starter.genre}
                  onClick={() => chooseStarter(starter.idea)}
                >
                  <span>{starter.genre}</span>
                  <strong>{starter.title}</strong>
                  <span className="public-starter-action">Use this starting point <span aria-hidden="true">↗</span></span>
                </button>
              ))}
            </div>
          </section>

          <section className="public-possibilities public-section public-examples">
            <div className="public-section-heading">
              <div>
                <span className="public-eyebrow">CINEMATIC MOMENTS</span>
                <h2>Imagine what comes next.</h2>
              </div>
              <p>Explore the existing local showreel, then start with a story that is yours.</p>
            </div>
            <div className="public-film-grid">
              {[
                {
                  film: "emerald-world",
                  label: "01 / FANTASY",
                  title: "Imagine another world.",
                  prompt:
                    "A cartographer discovers that the last unmapped valley redraws itself every time someone writes it down.",
                },
                {
                  film: "forest-light",
                  label: "02 / ADVENTURE",
                  title: "Follow your curiosity.",
                  prompt:
                    "A deep-forest ranger follows a trail of handmade markers left by someone who should have reached the coast weeks ago.",
                },
              ].map(({ film, label, title, prompt }) => (
                <article className="public-film-card" key={film}>
                  <CinematicVideo film={film} audioControl />
                  <div className="public-film-card-shade" />
                  <div className="public-film-card-copy">
                    <span>{label}</span>
                    <h3>{title}</h3>
                    <button
                      type="button"
                      onClick={() => chooseStarter(prompt)}
                    >Start with this idea</button>
                  </div>
                </article>
              ))}
            </div>
            <p className="public-film-footnote">
              These are sample cinematic moments, not previews of your project.
            </p>
          </section>

          <section id="questions" className="public-faq public-section">
            <div>
              <span className="public-eyebrow">GOOD TO KNOW.</span>
              <h2>A little clarity.</h2>
            </div>
            <div className="public-faq-list">
              {questions.map(([question, answer]) => (
                <details key={question}>
                  <summary>
                    {question}
                    <Plus size={19} />
                  </summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
          </section>

          <section className="public-final-cta">
            <CinematicVideo film="final-story" audioControl />
            <div className="public-final-shade" />
            <div>
              <span className="public-eyebrow light">YOUR NEXT CHAPTER.</span>
              <h2>
                A story only <em>you could tell.</em>
              </h2>
              <a href="#start-story" className="public-button public-button-lime">
                Create your first film
              </a>
            </div>
          </section>
        </div>
        <PublicFooter />
      </div>
    </PublicMotion>
  );
}
