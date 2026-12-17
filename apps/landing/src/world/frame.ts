// The one frame loop (architecture rule 2) and the world's lifecycle.

import { CLAIMS } from "../data/claims";
import { E, MAND, N, REQ, isEv, isM } from "../data/tender";
import { SIDE } from "../data/chapters";
import { DL, L, NC, ZMAX, type Pose } from "./arrangements";
import { drawHighlight } from "./highlight";
import { placeLabels, resetLabels } from "./labels";
import { W, W0, W1, measure, pOf, view } from "./layout";
import { attachPointer, landAll, stepOv } from "./manipulation";
import { CH, CW, F, clamp, ease, lerp, motion, watchMotion } from "./math";
import { HF, ctx, drag, els, input, ov, resetStore, rv, scr, theme } from "./store";
import { watchTheme } from "./theme";
import { placeThread, resetThread } from "./thread";
import { placeImpactEdges, placeWires, resetImpactEdges, resetWires } from "./wires";
import { GATE, NODES, WAVE, nodeOf } from "../data/impact";

/** Coarse scale steps per e-fold: about 4%, so the GPU never stretches a page more than 2%. */
const QSTEP = 24;

const A: Pose = { x: 0, y: 0, z: 0, r: 0, o: 0 };
const B: Pose = { x: 0, y: 0, z: 0, r: 0, o: 0 };

// Write caches: a style is written only when its string changes (rule 8).
const cTf: string[] = new Array(N).fill("");
const cOp: string[] = new Array(N).fill("");
const cZ = new Int32Array(N);
const cQ = new Float32Array(N);
const vis = new Uint8Array(N);
const state: string[] = new Array(N).fill("");
let lastNear = -1;
let lastSw = -1;
let hotPrev = -1;
let idxOn = -1;
/** Eased 0..1: whether a statement is selected. */
let selW = 0;
/** Eased 0..1 per document: how far it has moved to the reading plane. */
const fw = new Float32Array(N);
/** Seconds since each document's impact swell started; 0.6 or more means no swell. */
const bumpT = new Float32Array(N).fill(9);
let gateBlocked = false;

let last = 0;
let ys = 0;

function resetCaches() {
  cTf.fill("");
  cOp.fill("");
  cZ.fill(0);
  cQ.fill(0);
  vis.fill(0);
  state.fill("");
  lastNear = -1;
  lastSw = -1;
  hotPrev = -1;
  idxOn = -1;
  selW = 0;
  fw.fill(0);
  bumpT.fill(9);
  gateBlocked = false;
  els.card[NODES[GATE].id]?.classList.remove("blocked");
  for (const w of els.wrap) {
    if (!w) continue;
    delete w.dataset.s;
    w.classList.remove("hot");
  }
  for (const b of els.idxBtn) b?.classList.remove("on");
}

/** The overview's cited document: the ISO certificate, at the front when the page loads. */
const CITED = E(3);

/** The state a document shows in the nearest chapter: cited, lit, part, gap, or none. */
function desired(i: number, near: number): string {
  if (near === 0) return i === CITED && (input.cited || motion.reduced) ? "cited" : "";
  if (near === 1) return isM[i] ? "lit" : "";
  if (near === 2) {
    const r = REQ.find((q) => q.pg === i);
    return r ? (r.st === "met" ? "lit" : r.st) : "";
  }
  if (near === 3) {
    const cl = input.sel >= 0 ? CLAIMS[input.sel] : null;
    return cl && "src" in cl && cl.src === i ? "lit" : "";
  }
  if (near === 4) {
    // the cause is the source; everything downstream is hit once the wave reaches it
    const j = nodeOf[i];
    if (j < 0 || !reached(i)) return "";
    return j === input.causeNode ? "src" : "hit";
  }
  return "";
}

/** Whether the impact wave has reached document i. */
function reached(i: number) {
  const j = nodeOf[i];
  return j >= 0 && input.cause >= 0 && input.hop[j] <= input.wave;
}

function frame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (document.hidden) return;
  ctx.T += dt;

  // scroll is smoothed, so a wheel notch glides instead of jumping
  ys = motion.reduced ? scrollY : ys + (scrollY - ys) * (1 - Math.exp(-dt * 7));
  if (!drag.mode) {
    const k3 = 1 - Math.exp(-dt * 3);
    ctx.mx += (input.mxT - ctx.mx) * k3;
    ctx.my += (input.myT - ctx.my) * k3;
  }
  if (drag.mode !== "rotate") {
    // the sphere coasts after a drag, and its tilt settles back
    ctx.dyaw += rv.y * dt;
    ctx.dpitch += rv.p * dt;
    const k = Math.exp(-dt * 2.4);
    rv.y *= k;
    rv.p *= k;
    ctx.dpitch *= Math.exp(-dt * 0.5);
  }
  ctx.dpitch = clamp(ctx.dpitch, -1, 1);
  ctx.hoff += (input.hoffT - ctx.hoff) * (motion.reduced ? 1 : 1 - Math.exp(-dt * 3.5));
  ctx.yv = ys / view.vh;
  const FADE = theme.light ? 0.4 : 0.72; // depth fade: darker world in the dark theme

  const P = pOf(ys);
  input.curP = P;
  const c = Math.min(Math.floor(P), NC - 2),
    f = P - c;
  const t = motion.reduced ? (f < 0.5 ? 0 : 1) : ease(f);
  const G = lerp(view.Gs[c], view.Gs[c + 1], t);
  /** How present chapter k is: 1 inside its hold, 0 from 0.4 of a transition away. */
  const cw = (k: number) => clamp(1 - Math.abs(P - k) * 2.5, 0, 1);
  const near = Math.round(P);
  const sel = input.sel;

  // the one layout read this frame needs, before anything is written (rule 9)
  const rcSel = sel >= 0 && !ctx.portrait && cw(3) > 0.02 ? (els.claimBtn[sel]?.getBoundingClientRect() ?? null) : null;

  // the world slides to the opposite side of the text as chapters alternate
  const sw = ctx.portrait ? 0 : lerp(SIDE[c], SIDE[c + 1], t),
    dir = sw < 0.5 ? 1 : -1;
  W.x = lerp(W0.x, W1.x, sw);
  W.y = W0.y;
  W.w = W0.w;
  W.h = W0.h;
  W.cx = W.x + W.w / 2;
  W.cy = W.y + W.h / 2;
  if (Math.abs(sw - lastSw) > 0.002 && els.scrimL && els.scrimR) {
    els.scrimL.style.opacity = (1 - sw).toFixed(3);
    els.scrimR.style.opacity = sw.toFixed(3);
    lastSw = sw;
  }

  // the header marks the link of the chapter on screen; the first and last have none
  if (near !== lastNear) {
    els.navLink[lastNear]?.removeAttribute("aria-current");
    els.navLink[near]?.setAttribute("aria-current", "true");
    lastNear = near;
  }

  // the highlighted helix page: the hovered index row's page, else the hovered page
  const hotPg = near === 1 ? (input.idxHover >= 0 ? MAND[input.idxHover] : input.hoverCard) : -1;

  // evidence tracing: the cited document comes to the reading plane beside the text
  const inProof = cw(3);
  const cl = sel >= 0 ? CLAIMS[sel] : null;
  const focusId = cl && "src" in cl ? cl.src : -1;
  const kf = 1 - Math.exp(-dt * 5);
  selW += ((sel >= 0 ? 1 : 0) - selW) * (motion.reduced ? 1 : kf);
  // reading scale, floored onto a coarse step so the page lands with no fine scale left
  const FS = Math.exp(Math.floor(Math.log(Math.min(1, (W.w * 0.56) / CW, (W.h * 0.84) / CH)) * QSTEP + 1e-6) / QSTEP);
  const FX = W.cx + dir * W.w * 0.06,
    FY = W.cy;
  if (sel >= 0) input.threadP = motion.reduced ? 1 : Math.min(1, input.threadP + dt * 1.5);
  // change impact: the wave travels hop by hop; under reduced motion it completes at once
  if (input.cause >= 0) input.wave = motion.reduced ? 9 : Math.min(input.wave + dt * WAVE, 4.5);

  for (let i = 0; i < N; i++) {
    const wr = els.wrap[i];
    if (!wr) continue;
    L[c](i, A);
    L[c + 1](i, B);
    const ti = motion.reduced ? t : ease(clamp((f - DL[i]) / 0.78, 0, 1));
    const z = Math.min(lerp(A.z, B.z, ti), ZMAX);
    let r = lerp(A.r, B.r, ti),
      o = lerp(A.o, B.o, ti);
    const s = F / (F - z);
    // the readability rule lives here: nothing is ever drawn above its natural size
    let sc = Math.min(1, s * G),
      sx = W.cx + lerp(A.x, B.x, ti) * sc,
      sy = W.cy + lerp(A.y, B.y, ti) * sc;
    o *= 1 - FADE * (1 - clamp((s - 0.2) / 0.38, 0, 1)); // depth reads as falling into the dark

    // the cited document glides to the reading plane: upright, opaque, on top
    fw[i] += ((i === focusId && !ctx.portrait ? inProof : 0) - fw[i]) * (motion.reduced ? 1 : kf);
    const w = ease(clamp(fw[i], 0, 1));
    if (w > 0.001) {
      sx = lerp(sx, FX, w);
      sy = lerp(sy, FY, w);
      sc = lerp(sc, FS, w);
      r = lerp(r, 0, w);
      o = lerp(o, 1, w);
    } else if (isEv(i) && near === 3) o *= 1 - 0.74 * selW * inProof; // the rest of the wall dims
    const zi = w > 0.5 ? 9000 : 5000 + Math.round(z);

    // pages being held, thrown or filing themselves back: the overlay takes over, and
    // a returning page eases from wherever it is to where its arrangement wants it
    const v = ov[i];
    if (v) {
      if (stepOv(v, i, dt, sx, sy, sc, r)) ov[i] = null;
      else if (v.mode === "gone") o = 0;
      else {
        const k = v.mode === "return" ? ease(clamp(v.w, 0, 1)) : 1;
        sx = lerp(sx, v.x, k);
        sy = lerp(sy, v.y, k);
        sc = lerp(sc, v.s, k);
        r = lerp(r, v.r, k);
        o = lerp(o, v.o, k);
      }
    }

    scr.x[i] = sx;
    scr.y[i] = sy;
    scr.s[i] = sc;
    scr.o[i] = o;
    scr.r[i] = r;
    scr.z[i] = zi;

    if (o < 0.004) {
      if (vis[i]) {
        wr.style.visibility = "hidden";
        vis[i] = 0;
      }
      continue;
    }
    if (!vis[i]) {
      wr.style.visibility = "visible";
      vis[i] = 1;
    }
    // coarse step on the page (re-renders text), the remainder on the wrapper (GPU only)
    const q = Math.exp(Math.round(Math.log(Math.max(sc, 0.01)) * QSTEP) / QSTEP);
    if (q !== cQ[i]) {
      els.sc[i].style.transform = `scale(${q.toFixed(5)})`;
      cQ[i] = q;
    }
    // change impact: a short swell as the wave reaches a document, on the wrapper only,
    // so the coarse step (and the text) never changes because of it
    let swell = 1;
    if (bumpT[i] < 0.6) {
      bumpT[i] += dt;
      swell = 1 + 0.07 * Math.sin(Math.PI * clamp(bumpT[i] / 0.6, 0, 1));
    }
    const tf = `translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0) rotate(${r.toFixed(2)}deg) scale(${((sc / q) * swell).toFixed(4)})`;
    if (tf !== cTf[i]) {
      wr.style.transform = tf;
      cTf[i] = tf;
    }
    const os = o.toFixed(2);
    if (os !== cOp[i]) {
      wr.style.opacity = os;
      cOp[i] = os;
    }
    if (zi !== cZ[i]) {
      wr.style.zIndex = String(zi);
      cZ[i] = zi;
    }
    // state rings switch at once, with no transition (rule 6)
    const ds = desired(i, near);
    if (ds !== state[i]) {
      // the swell starts only on the change into src or hit, never on its own
      if (near === 4 && (ds === "hit" || ds === "src") && !motion.reduced) bumpT[i] = 0;
      state[i] = ds;
      wr.dataset.s = ds;
    }
  }
  // the readiness gate's stamp flips to Blocked when the wave reaches it, instantly
  const blocked = near === 4 && reached(NODES[GATE].id);
  if (blocked !== gateBlocked) {
    els.card[NODES[GATE].id]?.classList.toggle("blocked", blocked);
    gateBlocked = blocked;
  }
  if (hotPg !== hotPrev) {
    if (hotPrev >= 0) els.wrap[hotPrev]?.classList.remove("hot");
    if (hotPg >= 0) els.wrap[hotPg]?.classList.add("hot");
    hotPrev = hotPg;
  }

  // tender analysis index: the highlighted page's row, otherwise whichever page faces the reader
  let row = hotPg >= 0 ? MAND.indexOf(hotPg) : -1;
  if (row < 0 && near === 1) {
    let bf = 0.86;
    MAND.forEach((i, j) => {
      if (HF[i] > bf) {
        bf = HF[i];
        row = j;
      }
    });
  }
  if (row !== idxOn) {
    if (idxOn >= 0) els.idxBtn[idxOn]?.classList.remove("on");
    if (row >= 0) els.idxBtn[row]?.classList.add("on");
    idxOn = row;
  }

  placeLabels(cw, hotPg, reached);
  placeWires(cw(2));
  placeImpactEdges(cw(4), dt);
  // the evidence thread, from the statement's rect read at the top of the frame
  placeThread(sel, rcSel, ctx.portrait ? 0 : inProof * selW, input.threadP, dir);
}

let stopCurrent: (() => void) | null = null;

/**
 * Start the world: measure, attach every listener, run the frame loop. Idempotent:
 * while a world is running, a second call starts nothing and returns the same stop.
 * Stop cancels the loop and removes every listener; calling it twice is harmless.
 */
export function startWorld(): () => void {
  if (stopCurrent) return stopCurrent;

  const ac = new AbortController();
  const { signal } = ac;
  let raf = 0;

  resetStore();
  resetCaches();
  resetLabels();
  resetWires();
  resetThread();
  resetImpactEdges();
  measure();
  ys = scrollY;

  addEventListener("resize", measure, { signal });
  const ro = new ResizeObserver(() => measure());
  ro.observe(document.body);
  document.fonts?.ready.then(() => {
    if (!signal.aborted) measure();
  });
  attachPointer(signal);
  watchTheme(signal);
  drawHighlight(signal);
  // reduced motion is followed live; switching it on drops the parallax target, as a page
  // loaded with it on never sets one
  watchMotion(signal, (reduced) => {
    if (reduced) input.mxT = input.myT = 0;
  });

  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    frame(now);
  };
  raf = requestAnimationFrame((now) => {
    last = now;
    loop(now);
  });

  const stop = () => {
    if (signal.aborted) return;
    cancelAnimationFrame(raf);
    ac.abort();
    ro.disconnect();
    // React owns #cards' children: never leave one in #flying when the world stops
    landAll();
    if (stopCurrent === stop) stopCurrent = null;
  };
  stopCurrent = stop;
  return stop;
}
