import {
  CinematicVideo,
  MotionToggle,
} from "@/components/public/cinematic-video";

export function HeroSection() {
  return (
    <section className="public-hero" aria-labelledby="public-hero-heading">
      <div className="public-hero-panel">
        <CinematicVideo film="ltx-hero-20s" priority audioControl />
        <div className="public-hero-shade" />
        <div className="public-hero-copy">
          <span className="public-eyebrow light">
            <span className="public-live-dot" />
            STORYTELLING, WITH A FILMMAKING PARTNER
          </span>
          <h1 id="public-hero-heading">
            Your story, <em>on screen.</em>
          </h1>
          <p>
            Bring a first idea or an original script. Shape the story, plan
            cinematic shots, generate video takes, and edit the film you imagined.
          </p>
          <div className="public-hero-actions">
            <a href="#start-story" className="public-button public-button-lime">
              Create your first film
            </a>
            <a href="#how-it-works" className="public-hero-secondary">
              See how it works <span aria-hidden="true">↓</span>
            </a>
          </div>
        </div>
        <div className="public-hero-motion">
          <MotionToggle compact />
        </div>
      </div>
      <div className="public-hero-bottom">
        <span>One idea. Four creative stages.</span>
        <div>
          <span>SETUP</span>
          <i />
          <span>STORY</span>
          <i />
          <span>PRODUCTION</span>
          <i />
          <span>EDIT</span>
        </div>
      </div>
    </section>
  );
}
