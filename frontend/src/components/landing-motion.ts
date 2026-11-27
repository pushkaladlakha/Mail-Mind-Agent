/*! Scroll choreography adapted from Crimson Reach. MIT license in /assets/mail-mind/template-license.txt. */
import * as React from "react";
export const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
/** 0 → 1 as p moves from a to b */
export const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** how lit word i of n is (0 dim → 1 full) when the manifesto has revealed fraction r */
export const wordLevel = (i: number, n: number, r: number) => clamp(r * (n + 4) - i, 0, 1);

/** signed shortest offset of item i from the active index on a loop of n */
export const loopOffset = (i: number, active: number, n: number) => {
  let d = (((i - active) % n) + n) % n;
  if (d > n / 2) d -= n;
  return d;
};

/** a counter's shown value when its section has come in by p (0..1) */
export const countAt = (target: number, p: number) => Math.round(target * easeOut(clamp(p)));

/**
 * The journey stage, measured from the reference: a wide signal engraving (A) cuts into three panels (B), each panel
 * flips on Y into a card while it resizes (C), then the three cards fan out (D). `w` is the stage width.
 * Returns each panel's centre (x, y relative to the stage centre), size, Y flip and Z tilt, plus how far the
 * image is shifted inside the panel so the engraving stays continuous across the cuts.
 */
export function journeyFrame(p: number, w: number, h: number, reduced = false) {
  const phone = w < 760;
  const F = phone ? w * 0.92 : Math.min(1100, w * 0.78); // the uncut image
  const H0 = phone ? Math.min(h * 0.36, F * 0.62) : Math.min(520, h * 0.6); // uncut height
  const Hs = phone ? H0 : Math.min(464, h * 0.53); // height once cut
  const g = phone ? 8 : 36;
  const cw = phone ? Math.min(w * 0.46, 210) : (F - 2 * g) / 3; // the finished card
  const ch = phone ? Math.min(300, cw * 1.42) : Math.min(320, Hs);
  const fan = phone ? w * 0.27 : cw * 0.98;
  const split = reduced ? 1 : easeInOut(seg(p, 0.26, 0.4));
  const tilt = reduced ? 1 : easeInOut(seg(p, 0.6, 0.76));
  const panels = [0, 1, 2].map((i) => {
    const flip = reduced ? 1 : easeInOut(seg(p, 0.43 + i * 0.03, 0.62 + i * 0.03));
    const gap = g * split;
    const pw = (F - 2 * gap) / 3;
    const pwF = mix(pw, cw, flip);
    const phF = mix(mix(H0, Hs, split), ch, flip);
    const x0 = (i - 1) * (pw + gap);
    const x = mix(x0, (i - 1) * fan, flip) * (1 + 0.04 * tilt);
    const rz = [-12, 0, 8][i] * tilt;
    const y = [26, 0, 12][i] * tilt * (phone ? 0.6 : 1);
    // the image inside a panel is pinned to where that third of the uncut picture sat
    return {
      x,
      y,
      w: pwF,
      h: phF,
      ry: 180 * flip,
      rz,
      cut: split,
      bgX: -(i * (F / 3) + (F / 3 - pwF) / 2),
    };
  });
  return { F, H0, panels, titleO: reduced ? 1 : mix(0.55, 1, seg(p, 0.2, 0.4)) };
}

/** the featured stage: a giant title shrinks to the top while the carousel rises under it */
export function featuredFrame(p: number, big: number, reduced = false) {
  const t = reduced ? 1 : easeInOut(seg(p, 0.46, 0.84));
  const c = reduced ? 1 : easeOut(seg(p, 0.6, 0.94));
  return {
    scale: mix(big, 1, t),
    lift: 1 - t,
    carY: 1 - c,
    carO: c,
    subO: reduced ? 1 : seg(p, 0.8, 0.94),
  };
}

export function useLandingMotion(
  rootRef: React.RefObject<HTMLDivElement | null>,
  targets: readonly number[],
) {
  const [counts, setCounts] = React.useState(targets.map(() => 0));
  // the scroll choreography: one rAF per scroll, writing transforms straight to the DOM
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const $ = (s: string) => root.querySelector(s) as HTMLElement | null;
    const $$ = (s: string) => Array.from(root.querySelectorAll(s)) as HTMLElement[];
    const nav = $(".cr-nav"),
      hero = $(".cr-hero"),
      manifesto = $(".cr-manifesto"),
      wordEls = $$(".cr-word"),
      journey = $(".cr-journey"),
      jtitle = $(".cr-jtitle"),
      panels = $$(".cr-panel"),
      fronts = $$(".cr-front"),
      flips = $$(".cr-flip"),
      feat = $(".cr-feat"),
      ftitle = $(".cr-ftitle"),
      fcar = $(".cr-fcar"),
      fsub = $(".cr-fsub"),
      contact = $(".cr-contact"),
      cta = $(".cr-cta"),
      ctaImg = $(".cr-cta-img"),
      ctaText = $(".cr-cta-text");
    let raf = 0;
    let last = "";
    let lastReveal = -1;
    let lastJourney = "";
    const tick = () => {
      const reduced = preference.matches;
      raf = 0;
      const vh = window.innerHeight;
      const vw = root.clientWidth;
      const rootTop = root.getBoundingClientRect().top;
      // nav: full bar over the hero, a floating pill once you scroll
      if (nav && hero) {
        const pill = -rootTop > hero.offsetHeight * 0.72;
        nav.classList.toggle("cr-pill", pill);
        const sections = root.querySelectorAll<HTMLElement>("[data-nav-section]");
        let current = "";
        sections.forEach((section) => {
          if (section.getBoundingClientRect().top <= vh * 0.5) current = section.id;
        });
        nav.querySelectorAll<HTMLAnchorElement>(".cr-links a").forEach((link) => {
          if (link.hash === "#" + current) link.setAttribute("aria-current", "location");
          else link.removeAttribute("aria-current");
        });
        // the bar rides on the hero card until it turns into the floating pill
        nav.style.marginTop = pill ? "0px" : Math.min(0, rootTop) + "px";
      }
      if (manifesto) {
        const r = manifesto.getBoundingClientRect();
        const rev = reduced ? 1 : clamp((vh * 0.25 - r.top) / (r.height - vh * 0.6));
        if (rev !== lastReveal) {
          lastReveal = rev;
          wordEls.forEach((word, i) => {
            word.style.opacity = String(0.55 + 0.45 * wordLevel(i, wordEls.length, rev));
          });
        }
      }
      if (journey) {
        const r = journey.getBoundingClientRect();
        const p = reduced ? 1 : clamp(-r.top / Math.max(1, r.height - vh));
        const pose = [p, vw, vh, reduced].join("|");
        if (pose !== lastJourney) {
          lastJourney = pose;
          const f = journeyFrame(p, vw, vh, reduced);
          if (jtitle) jtitle.style.opacity = String(f.titleO);
          f.panels.forEach((q, i) => {
            const el = panels[i];
            if (!el) return;
            // uncut panels overlap by a pixel so no seam shows; inner corners round only once cut
            el.style.width = q.w + (q.cut < 0.02 ? 1 : 0) + "px";
            el.style.height = q.h + "px";
            el.style.transform =
              "translate(" +
              (q.x - q.w / 2) +
              "px," +
              (q.y - q.h / 2) +
              "px) rotate(" +
              q.rz +
              "deg)";
            // Bring a tapped card into full view once the mobile fan has opened.
            el.toggleAttribute("data-readable", vw < 760 && q.ry === 180 && (p >= 0.76 || reduced));
            if (vw < 760) el.style.setProperty("--read-offset", -q.x + "px");
            if (flips[i]) flips[i].style.transform = "rotateY(" + q.ry + "deg)";
            if (fronts[i]) {
              fronts[i].style.setProperty("--sheet-width", f.F + "px");
              fronts[i].style.setProperty("--sheet-x", q.bgX + "px");
              const r = 16 * q.cut + "px";
              fronts[i].style.borderRadius =
                i === 0 ? "16px " + r + " " + r + " 16px" : i === 2 ? r + " 16px 16px " + r : r;
            }
          });
        }
      }
      if (feat && ftitle && fcar) {
        const r = feat.getBoundingClientRect();
        const p = -r.top / (r.height - vh);
        const f = featuredFrame(p, vw < 760 ? 1.7 : 3.3, reduced);
        ftitle.style.transform =
          "translateY(" + f.lift * (vh * 0.5 - 130) + "px) scale(" + f.scale + ")";
        fcar.style.transform = "translateY(" + f.carY * vh * 0.6 + "px)";
        fcar.style.opacity = String(f.carO);
        if (fsub) fsub.style.opacity = String(f.subO);
      }
      if (contact) {
        const r = contact.getBoundingClientRect();
        const p = reduced ? 1 : clamp((vh - r.top) / (vh * 0.9));
        const next = targets.map((n) => countAt(n, p));
        const key = next.join(",") + (p > 0.35 ? "t" : "");
        if (key !== last) {
          last = key;
          setCounts(next);
          contact.classList.toggle("cr-in", p > 0.35);
        }
      }
      if (cta && ctaImg && ctaText) {
        const r = cta.getBoundingClientRect();
        const p = reduced ? 1 : easeOut(clamp((vh - r.top) / (vh * 0.85)));
        cta.style.transform = "scale(" + mix(0.9, 1, p) + ")";
        cta.style.borderRadius = mix(40, 16, p) + "px";
        ctaImg.style.transform = "scale(" + mix(1.18, 1, p) + ")";
        ctaText.style.filter = "blur(" + mix(14, 0, seg(p, 0.35, 1)) + "px)";
        ctaText.style.opacity = String(mix(0, 1, seg(p, 0.3, 0.9)));
      }
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    tick();
    preference.addEventListener("change", on);
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      preference.removeEventListener("change", on);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      cancelAnimationFrame(raf);
    };
  }, [rootRef, targets]);

  return counts;
}
