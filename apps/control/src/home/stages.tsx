import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { serve, type Demo } from "./demos.js";
import type { Place, Studio } from "./scene.js";

export type Scene = "loading" | "ready" | "flat";

// Shows each app once: the sentence, the milk, then the app itself.
// The page stays complete when the 3D studio is missing or slow.
export function useStudio() {
  const root = useRef<HTMLDivElement>(null);
  const studio = useRef<Studio>(undefined);
  const [scene, setScene] = useState<Scene>("loading");

  useEffect(() => {
    let gone = false, flat = false, timer = 0;
    const stages = [...root.current!.querySelectorAll<HTMLElement>(".stage")];
    const flatten = () => {
      studio.current?.dispose();
      studio.current = undefined;
      flat = true;
      if (!gone) setScene("flat");
    };
    async function load() {
      // Give the poster the first network slot. An unavailable or very slow
      // image must never delay the interactive examples.
      const poster = document.querySelector<HTMLImageElement>(".print-hero img");
      if (poster) await Promise.race([
        poster.decode().catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1400)),
      ]);
      if (gone) return;
      const [{ createStudio }] = await Promise.all([
        import("./scene.js"),
        Promise.race([
          document.fonts.load('800 1em "Bricolage Grotesque Variable"').catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 1200)),
        ]),
      ]);
      if (gone) return;
      const places = stages.map((stage): Place => {
        const find = <T extends HTMLElement>(name: string) => stage.querySelector<T>(name)!;
        return { demo: stage.dataset.demo as Demo, host: find(".set"), still: find("canvas"), pane: find(".pane"), slot: find(".slot") };
      });
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const first = innerWidth;
      const created = await createStudio(places, reduced, flatten);
      // The graphics context can be lost while the studio is being built.
      if (gone || flat) return created.dispose();
      studio.current = created;
      // The window can also change while the studio is being built.
      if (innerWidth !== first) created.arrange();
      setScene("ready");
    }
    // An interactive demo is useful even on a metered connection.
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData) flatten();
    else load().catch(flatten);
    let width = innerWidth;
    const resize = () => {
      // Phones resize the page whenever their address bar hides.
      if (innerWidth === width && matchMedia("(pointer: coarse)").matches) return;
      width = innerWidth;
      clearTimeout(timer);
      timer = window.setTimeout(() => studio.current?.arrange(), 120);
    };
    addEventListener("resize", resize);
    return () => {
      gone = true;
      clearTimeout(timer);
      removeEventListener("resize", resize);
      studio.current?.dispose();
      studio.current = undefined;
    };
  }, []);
  return { root, studio, scene };
}

function useSeen<T extends HTMLElement>(ratio: number, margin = "0px") {
  const target = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setSeen(true);
    }, { threshold: ratio, rootMargin: margin });
    observer.observe(target.current!);
    return () => observer.disconnect();
  }, [seen, ratio, margin]);
  return [target, seen] as const;
}

export function Stage({ demo, index, name, said, scene, studio }: {
  demo: Demo; index: number; name: string; said: string; scene: Scene; studio: React.RefObject<Studio | undefined>;
}) {
  const [near, isNear] = useSeen<HTMLDivElement>(0, "60% 0px");
  const [bubble, isRead] = useSeen<HTMLParagraphElement>(.6);
  const [pane, isSeen] = useSeen<HTMLDivElement>(.4);
  // A quick scroll can jump over the sentence.
  const isSaid = index === 0 || isRead || isSeen;
  const frame = useRef<HTMLIFrameElement>(null);
  const [told, setTold] = useState(false);
  const [full, setFull] = useState(index === 0);
  const words = said.split(" ");

  // Start the SDK only after hydration installs its listener. A slow first
  // script must not use up the demo's request timeout on an unbound frame.
  const active = isNear || index === 0;
  useLayoutEffect(() => {
    if (!active) return;
    const element = frame.current!;
    const stop = serve(element, demo);
    element.src = `/demo/${demo}/index.html`;
    return stop;
  }, [active, demo]);

  useEffect(() => {
    if (!isSaid) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => setTold(true), still ? 0 : words.length * 85 + 350);
    return () => clearTimeout(timer);
  }, [isSaid, words.length]);

  useEffect(() => {
    if (full || (scene !== "flat" && (!told || !isSeen))) return;
    if (scene === "ready") return studio.current?.play(index, () => setFull(true));
    if (scene === "flat") return setFull(true);
    // Too slow a connection for the show. The app matters more.
    const timer = setTimeout(() => setFull(true), 1800);
    return () => clearTimeout(timer);
  }, [told, isSeen, full, scene, index, studio]);

  const drag = useRef<{ x: number; at: number; speed: number; moved: boolean }>(undefined);
  const grab = useCallback((event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, at: event.timeStamp, speed: 0, moved: false };
  }, []);
  const move = useCallback((event: React.PointerEvent) => {
    const from = drag.current;
    if (!from) return;
    const by = (event.clientX - from.x) * .012;
    if (!by) return;
    const speed = by / Math.max(.008, (event.timeStamp - from.at) / 1000);
    drag.current = { x: event.clientX, at: event.timeStamp, speed, moved: true };
    studio.current?.turn(index, by);
  }, [index, studio]);
  const drop = useCallback((event: React.PointerEvent) => {
    const from = drag.current;
    drag.current = undefined;
    if (from?.moved && event.timeStamp - from.at < 80) studio.current?.turn(index, 0, Math.max(-9, Math.min(9, from.speed)));
  }, [index, studio]);

  return (
    <div className="stage" data-demo={demo} data-said={isSaid} data-full={full} ref={near}>
      <div className="set"><canvas aria-hidden="true" /></div>
      <p className="said" ref={bubble}>
        <small>Vous, à votre agent</small>
        <q>{index === 0 ? said : words.map((word, i) => <span key={i} style={{ animationDelay: i * 85 + "ms" }}>{word} </span>)}</q>
      </p>
      <div className="pane" ref={pane}>
        <iframe
          ref={frame} title={name + ", démonstration"} sandbox="allow-scripts" referrerPolicy="no-referrer"
          inert={!full} tabIndex={full ? 0 : -1}
        />
      </div>
      <button
        className="slot" aria-label="Tourner la brique de lait" disabled={scene !== "ready"}
        onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}
        onClick={event => { if (!event.detail) studio.current?.turn(index, 0, 6.3); }}
      />
      <div className="note">
        <p>Essayez l’app ici, tout reste dans cet onglet.{" "}
          <a href={"https://github.com/StanGirard/Milk/tree/main/examples/" + demo}>Voir le code</a>
        </p>
        {scene === "ready" && <button className="replay" type="button" disabled={!full} onClick={() => {
          if (!studio.current) return;
          setFull(false);
          studio.current.play(index, () => setFull(true), true);
        }}>
          <RotateCcw /> {index === 0 ? "Animer la brique" : "Rejouer"}
        </button>}
      </div>
    </div>
  );
}
