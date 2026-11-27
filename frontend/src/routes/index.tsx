import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/hooks/useAuth";
import { landingMessages } from "@/lib/landing-samples";
import { loopOffset, useLandingMotion } from "@/components/landing-motion";
import { WavesShaderBg } from "@/components/ui/waves-shader-bg";
import { ParticleTitle } from "@/components/ui/particle-title";
import "@/components/landing.css";
import { InterfacePreview } from "@/components/InterfacePreview";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Mail Mind · Campus email triage" },
      {
        name: "description",
        content: "Mail Mind sorts campus email and extracts deadlines and action items.",
      },
    ],
  }),
  component: Landing,
});

const sections = ["Pipeline", "Architecture", "Interface"];
const stages = [
  {
    name: "Priority filter",
    title: "Stage 1",
    lines: [
      "Regex rules and a Devanagari Unicode guard for Hindi circulars.",
      "8,000-dimensional TF-IDF and a 200-tree random forest.",
      "Batch processing scores mail 18× faster.",
    ],
    metric: "~5 ms",
    caption: "per email",
  },
  {
    name: "Self-hosted language model",
    title: "Stage 2",
    lines: [
      "Self-hosted, domain-adapted Gemma 3 4B.",
      "Continued pretraining and supervised fine-tuning on campus language.",
      "Strict JSON summaries, deadlines and action items for English, Hindi and Hinglish mail.",
    ],
    metric: "4B",
    caption: "model parameters",
  },
  {
    name: "Priority inbox",
    title: "Inbox",
    lines: [
      "Urgent, Academic, Admin and Low Priority buckets.",
      "Cached summaries alongside the original message.",
      "Move through mail with J and K. Press / to search.",
    ],
    metric: "J / K",
    caption: "next / previous",
  },
];
const journey = [
  ["Every campus email", "Course updates, hostel circulars, and Hindi notices in one place."],
  ["5ms ML triage", "Regex, TF-IDF, and Random Forest separate urgent mail from noise."],
  ["Clear action items", "Self-hosted Gemma 3 4B extracts summaries and deadlines."],
];
const terms = [
  "Academic",
  "Deadlines",
  "Administration",
  "Placements",
  "Campus events",
  "Circulars",
];
const targets = [8000, 200, 18];
const manifest = [
  "Campus inboxes bury real deadlines in noise.",
  "Mail Mind filters every email in 5ms and shows what matters.",
];
const cssOffset = (d: number) => ({ "--d": d }) as CSSProperties;
function Roll({ children }: { children: ReactNode }) {
  return (
    <span className="cr-roll">
      <span>{children}</span>
      <span aria-hidden="true">{children}</span>
    </span>
  );
}
function Digits({ value, digits }: { value: number; digits: number }) {
  return (
    <span className="cr-odo" aria-label={String(value)}>
      {String(value)
        .padStart(digits, "0")
        .split("")
        .map((n, i) => (
          <span className="cr-odo-col" aria-hidden="true" key={i}>
            <span style={{ transform: `translateY(-${Number(n) * 10}%)` }}>
              {Array.from("0123456789", (k) => (
                <span key={k}>{k}</span>
              ))}
            </span>
          </span>
        ))}
    </span>
  );
}
function Landing() {
  const root = useRef<HTMLDivElement>(null);
  const counts = useLandingMotion(root, targets);
  const waveSlices = useRef<(HTMLCanvasElement | null)[]>([]);
  const copyWaveSlices = useCallback((source: HTMLCanvasElement) => {
    // Each folding face samples its part of the same frame before WebGL presents it.
    const ratio = source.width / source.clientWidth;
    for (const slice of waveSlices.current) {
      const face = slice?.parentElement;
      if (!slice || !face) continue;
      const width = Math.max(1, Math.round(face.clientWidth * ratio));
      if (slice.width !== width) slice.width = width;
      if (slice.height !== source.height) slice.height = source.height;
      const offset = -parseFloat(face.style.getPropertyValue("--sheet-x")) * ratio;
      slice
        .getContext("2d")
        ?.drawImage(source, offset, 0, width, source.height, 0, 0, width, source.height);
    }
  }, []);
  const [clock, setClock] = useState("");
  const [work, setWork] = useState(0);
  const [sample, setSample] = useState(0);
  const { user, enterDemoMode } = useAuth();
  const navigate = useNavigate();
  const dest = user ? "/dashboard" : "/connect";
  const message = landingMessages[sample];
  const json = JSON.stringify(
    {
      summary: message.stage.summary,
      category: message.stage.category,
      deadline: message.extractedDates[0]?.date.slice(0, 10) ?? null,
      action_required: message.actionRequired,
    },
    null,
    2,
  );
  useEffect(() => {
    const format = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Kolkata",
    });
    const tick = () => setClock(format.format(new Date()));
    tick();
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, []);
  const navLinks = sections.map((s) => (
    <a key={s} href={"#" + s.toLowerCase()}>
      <Roll>{s}</Roll>
    </a>
  ));
  const inboxLink = (label: string) => (
    <Link className="cr-btn" to={dest}>
      <Roll>{label}</Roll>
    </Link>
  );
  return (
    <div
      className="cr-root"
      ref={root}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
        const section = anchor && document.getElementById(anchor.hash.slice(1));
        if (section) {
          event.preventDefault();
          section.scrollIntoView({
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          });
        }
      }}
    >
      <div className="cr-navwrap">
        <nav className="cr-nav" aria-label="Main navigation">
          <a className="cr-logo" href="#top">
            Mail Mind.
          </a>
          <div className="cr-links">{navLinks}</div>
          {inboxLink(user ? "Open Inbox" : "Sign In")}
        </nav>
      </div>
      <main>
        <section className="cr-hero" id="top">
          <div className="cr-hero-card">
            <WavesShaderBg className="pointer-events-none absolute inset-0 z-0 h-full w-full" />
            <div className="cr-wave-scrim" aria-hidden="true" />
            <div className="cr-hero-copy">
              <h1 className="cr-hero-title text-5xl tracking-tight md:text-7xl">Mail Mind</h1>
              <ParticleTitle
                text="Sort campus mail. Find deadlines."
                className="h-[110px] max-w-3xl md:h-[140px]"
              />
              <p className="cr-hero-description cr-in-word" style={{ animationDelay: ".95s" }}>
                A fast ML filter flags important emails and a self-hosted model extracts action
                items.
              </p>
            </div>
            <div className="cr-hero-foot">
              <time>{clock}</time>
              <a className="cr-explore" href="#overview">
                <span>Scroll to Explore</span>
                <span aria-hidden="true">Scroll to Explore</span>
              </a>
              <span>IITD, IST</span>
            </div>
          </div>
        </section>
        <section className="cr-manifesto cr-dots" id="overview">
          <div className="cr-mstage">
            <p className="cr-mtext" aria-label={manifest.join(" ")}>
              {manifest.map((line) => (
                <span className="cr-manifest-line" aria-hidden="true" key={line}>
                  {line.split(" ").map((word, i) => (
                    <span className="cr-word" key={i}>
                      {word}{" "}
                    </span>
                  ))}
                </span>
              ))}
            </p>
            <ul className="cr-topics" aria-label="Campus email topics">
              {terms.map((term) => (
                <li key={term}>{term}</li>
              ))}
            </ul>
          </div>
        </section>
        <section className="cr-journey cr-dots">
          <div className="cr-jstage">
            <h2 className="cr-h2 cr-jtitle">How Mail Mind works</h2>
            <div className="cr-jcards">
              {journey.map(([name, desc], i) => (
                <div className="cr-panel" key={name}>
                  <div className="cr-flip">
                    <div className="cr-face cr-front" aria-hidden="true">
                      {i === 1 ? (
                        <WavesShaderBg className="cr-wave-sheet" onFrame={copyWaveSlices} />
                      ) : (
                        <canvas
                          className="cr-wave-slice"
                          ref={(node) => {
                            waveSlices.current[i] = node;
                          }}
                        />
                      )}
                    </div>
                    <div className={"cr-face cr-back cr-tone-" + ["dark", "forest", "silver"][i]}>
                      <div className="cr-back-in">
                        <span>0{i + 1}</span>
                        <svg
                          className="cr-card-figure"
                          viewBox="0 0 120 46"
                          aria-hidden="true"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinejoin="round"
                        >
                          {i === 0 ? (
                            <path d="M4 14h57v29H4z M4 14l28.5 17L61 14 M11 9h57v28 M18 4h57v28" />
                          ) : i === 1 ? (
                            <path d="M4 6h23l18 17h19 M4 23h37 M4 40h23l18-17 M65 12h42v23H65z M76 23l5 5 12-12" />
                          ) : (
                            <path d="M4 5h15v15H4z M7 12l3 3 6-7 M27 12h55 M4 28h15v15H4z M27 35h40" />
                          )}
                        </svg>
                        <h3>{name}</h3>
                        <p>{desc}</p>
                        <button
                          type="button"
                          className="cr-read-card"
                          aria-label={`Read card ${i + 1}: ${name}`}
                          onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") event.currentTarget.blur();
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="cr-services" id="pipeline" data-nav-section>
          <header className="cr-head">
            <h2 className="cr-h2 cr-h2-lg">The pipeline</h2>
            <p>Only flagged emails go to the language model.</p>
          </header>
          <div className="cr-rows">
            {stages.map((s, i) => (
              <article className="cr-row" key={s.name}>
                <div className="cr-row-title">
                  <span>{s.title}</span>
                  <h3>{s.name}</h3>
                </div>
                <ul>
                  {s.lines.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
                <div className="cr-row-img">
                  <div className={"mm-plate plate-" + i}>
                    <strong>{s.metric}</strong>
                    <small>{s.caption}</small>
                  </div>
                </div>
              </article>
            ))}
          </div>
          <a className="cr-btn cr-vision" href="#architecture">
            <Roll>Trace a message</Roll>
          </a>
        </section>
        <section className="cr-feat" id="architecture" data-nav-section>
          <div className="cr-fstage">
            <header className="cr-fhead">
              <h2 className="cr-ftitle">Architecture</h2>
              <ol className="cr-fsub cr-flow" aria-label="Email processing stages">
                <li>
                  <strong>Stage 1 · Priority filter</strong>
                  <span>~5ms · Regex, TF-IDF, Random Forest + Hindi check</span>
                </li>
                <li>
                  <strong>Stage 2 · Summarize</strong>
                  <span>Self-hosted Gemma 3 4B</span>
                </li>
                <li>
                  <strong>JSON output</strong>
                  <span>Summary, category &amp; deadline</span>
                </li>
              </ol>
            </header>
            <div className="cr-fcar">
              <div className="cr-ftrack">
                {["Raw campus email", "Stage-1 trace", "Structured JSON"].map((title, i) => {
                  const d = loopOffset(i, work, 3);
                  return (
                    <article
                      key={title}
                      className="cr-work"
                      data-d={d === 0 ? "c" : "s"}
                      style={cssOffset(d)}
                      onClick={() => setWork(i)}
                      aria-hidden={d !== 0}
                    >
                      <div className="cr-work-img">
                        <div className="mm-message">
                          <small>{title}</small>
                          {i === 0 ? (
                            <>
                              <h3>{message.subject}</h3>
                              <p>{message.sender}</p>
                              <p>{message.bodySnippet.split("\n\n")[1]}</p>
                            </>
                          ) : i === 1 ? (
                            <>
                              <h3>{message.stage.prediction}</h3>
                              <dl>
                                {[
                                  ["Regex hit", message.trace?.regex ?? "None"],
                                  ["RF confidence", message.mlConfidence + "%"],
                                  ["Inference latency", message.trace?.latency + " ms"],
                                ].map(([k, v]) => (
                                  <div key={k}>
                                    <dt>{k}</dt>
                                    <dd>{v}</dd>
                                  </div>
                                ))}
                              </dl>
                            </>
                          ) : (
                            <pre>{json}</pre>
                          )}
                        </div>
                      </div>
                      <h3>{title}</h3>
                    </article>
                  );
                })}
                <button
                  className="cr-arrow cr-prev"
                  aria-label="Previous stage"
                  onClick={() => setWork((work + 2) % 3)}
                >
                  ←
                </button>
                <button
                  className="cr-arrow cr-next"
                  aria-label="Next stage"
                  onClick={() => setWork((work + 1) % 3)}
                >
                  →
                </button>
              </div>
              <label className="mm-select">
                Sample message{" "}
                <select value={sample} onChange={(e) => setSample(Number(e.target.value))}>
                  {landingMessages.map((m, i) => (
                    <option key={m.id} value={i}>
                      {m.sender}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>
        <InterfacePreview />
        <section className="cr-contact">
          <header className="cr-head">
            <h2 className="cr-h2 cr-h2-lg">Filter specifications</h2>
          </header>
          <div className="cr-cgrid">
            <div className="cr-people">
              {["TF-IDF", "Random forest"].map((n, i) => (
                <div className="cr-person" key={n}>
                  <div className="mm-glyph">{i ? "⋔" : "≋"}</div>
                  <h3>{n}</h3>
                  <p>{i ? "Predict email priority" : "Measure term frequency"}</p>
                </div>
              ))}
            </div>
            <div className="cr-stats">
              {["TF-IDF dimensions", "Decision trees", "Batched speedup"].map((t, i) => (
                <div className="cr-stat" key={t}>
                  <span className="cr-num">
                    <Digits value={counts[i]} digits={String(targets[i]).length} />
                    {i === 2 ? "×" : ""}
                  </span>
                  <h3>{t}</h3>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="cr-ctawrap">
          <div className="cr-cta">
            <WavesShaderBg className="cr-cta-img pointer-events-none" />
            <div className="cr-cta-text">
              <h2>Open your campus inbox.</h2>
              {inboxLink("Open Inbox")}
            </div>
            <footer className="cr-foot">
              <a className="cr-logo" href="#top">
                Mail Mind.
              </a>
              {!user && (
                <button
                  className="cr-mail"
                  onClick={async () => {
                    await enterDemoMode();
                    await navigate({ to: "/dashboard" });
                  }}
                >
                  Try sample inbox
                </button>
              )}
              <div className="cr-flinks">{navLinks}</div>
            </footer>
          </div>
        </section>
      </main>
    </div>
  );
}
