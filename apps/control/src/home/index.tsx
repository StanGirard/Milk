import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { Cover } from "../art.js";
import { Brand } from "../ui.js";
import type { Stage } from "./scene.js";
import "@fontsource/bagel-fat-one/latin-400.css";
import "./home.css";

const repository = "https://github.com/StanGirard/Milk";

// The headline is part of the picture. Give its font a moment to arrive.
export async function lettering() {
  await Promise.race([
    document.fonts.load('1em "Bagel Fat One"').catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 1200)),
  ]);
}

function Drip() {
  return (
    <svg className="drip" aria-hidden="true" viewBox="0 0 1440 150" preserveAspectRatio="xMidYMin slice">
      <path d="M0 0H1440V44C1418 44 1412 60 1410 78S1376 96 1374 74S1352 38 1318 38S1262 50 1258 92S1250 140 1230 140S1204 122 1202 88S1184 46 1140 46S1068 34 1046 52S1034 96 1014 96S988 82 984 62S948 34 900 36S826 44 818 74S808 118 788 118S762 100 760 72S738 40 690 40S600 32 578 56S570 130 548 130S522 108 520 72S494 42 450 44S384 34 372 58S362 92 344 92S322 78 316 58S274 38 228 40S172 48 166 82S156 112 138 112S114 96 110 66S66 42 0 44Z" />
    </svg>
  );
}

function Start({ children = "Créer mon organisation" }: { children?: ReactNode }) {
  return <a className="pour" href="/register">{children} <ArrowRight /></a>;
}

const products = [
  {
    slug: "pistes", title: "On en fait du beurre.",
    text: <><strong>Pistes</strong> met deux affiches de festival côte à côte. Chacun vote, toute l’équipe voit les choix.</>,
    from: "une table de votes, les comptes de l’équipe.",
  },
  {
    slug: "point-du-matin", title: "Du fromage.",
    text: <><strong>Point du matin</strong> présente les appels d’offres comme un journal. Chacun y garde ses propres notes.</>,
    from: "des notes privées, une connexion à Crispy (facultative).",
  },
  {
    slug: "signal", title: "Des yaourts.",
    text: <><strong>Signal</strong> déroule 48 heures de houle. L’équipe annote les relevés dans un journal commun.</>,
    from: "un journal partagé, des mesures fictives.",
  },
];

// Loads the 3D scene after the text. The page stays complete without it.
function useStage() {
  const story = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "flat">("loading");
  useEffect(() => {
    let stage: Stage | undefined;
    let gone = false;
    const beats = [...story.current!.querySelectorAll<HTMLElement>(".beat")];
    const track = () => {
      if (!stage) return;
      const { top, height } = story.current!.getBoundingClientRect();
      const step = Math.max(0, -top / (height / beats.length));
      stage.move(step);
      // The view changes between two stops, and with it what the text stands on.
      beats.forEach((beat, i) => {
        beat.style.opacity = String(Math.min(1, Math.max(0, 1.9 - Math.abs(step - i) * 4.2)));
      });
    };
    const flatten = () => {
      stage?.dispose();
      stage = undefined;
      if (gone) return;
      for (const beat of beats) beat.style.opacity = "";
      setState("flat");
    };
    async function load() {
      const { createStage } = await import("./scene.js");
      const [pistes, matin, signal] = story.current!.querySelectorAll<SVGSVGElement>("svg.cover");
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const created = await createStage(canvas.current!, { pistes, matin, signal }, still, flatten);
      if (gone) return created.dispose();
      stage = created;
      track();
      setState("ready");
    }
    load().catch(flatten);
    addEventListener("scroll", track, { passive: true });
    addEventListener("resize", track);
    return () => {
      gone = true;
      removeEventListener("scroll", track);
      removeEventListener("resize", track);
      stage?.dispose();
    };
  }, []);
  return { story, canvas, state };
}

// Browser bars take the colour of the page behind them.
function useBlueBars() {
  useEffect(() => {
    const bars = [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")];
    const colors = bars.map((bar) => bar.content);
    for (const bar of bars) bar.content = "#183fc3";
    return () => bars.forEach((bar, i) => { bar.content = colors[i]; });
  }, []);
}

export default function Home() {
  useBlueBars();
  const { story, canvas, state } = useStage();
  return (
    <div className="home">
      <title>Milk · L’ingrédient de base de vos applications internes</title>
      <a className="skip" href="#recette">Aller au contenu</a>
      <div className="story" data-scene={state} ref={story}>
        <h1><span><b>Tout</b> <b>part</b></span> <span><b>du</b> <b>lait.</b></span></h1>
        <div className="stage"><div className="pin"><canvas ref={canvas} aria-hidden="true" /></div></div>
        <header>
          <Brand href="/" />
          <a className="login" href="/login">Se connecter</a>
        </header>
        <section className="beat intro">
          <div>
            <p>Avec du lait, on fait du beurre, du fromage, des yaourts. Avec Milk, votre agent fait les applications
              internes de votre équipe.</p>
            <Start />
          </div>
        </section>
        {products.map(({ slug, title, text, from }) => (
          <section className="beat" key={slug}>
            <div>
              <Cover slug={slug} />
              <h2>{title}</h2>
              <p>{text}</p>
              <p className="from"><b>Ingrédients :</b> {from}</p>
            </div>
          </section>
        ))}
        <section className="beat sky">
          <div>
            <h2>Et ce qui vous manque.</h2>
            <p>Le planning des congés, le stock de l’atelier, les questions des clients. Une application commence par une
              phrase à votre agent.</p>
            <Start />
          </div>
        </section>
      </div>

      <main>
        <section className="ingredients">
          <div>
            <h2 className="sr">Ce que contient Milk</h2>
            <p><b>Ingrédients :</b> base de données PostgreSQL, comptes et invitations, accès réglés personne par
              personne, connecteurs MCP, aperçus avant publication, retour à une version précédente, connexion avec
              Google*, e‑mails*, sous-domaines*. <b>Peut contenir des traces de JavaScript.</b></p>
            <small>* Selon les réglages de l’instance.</small>
          </div>
          <table>
            <caption>Valeurs pour une application</caption>
            <tbody>
              <tr><th scope="row">Base de données</th><td>1, rien qu’à elle</td></tr>
              <tr><th scope="row">Environnements</th><td>2, aperçu et production</td></tr>
              <tr><th scope="row">Adresse</th><td>1, toujours la même</td></tr>
              <tr><th scope="row">Serveur à écrire</th><td>0</td></tr>
              <tr><th scope="row">Licence</th><td>MIT</td></tr>
            </tbody>
          </table>
        </section>

        <section className="recipe" id="recette" tabIndex={-1}>
          <Drip />
          <h2>La recette</h2>
          <ol>
            <li>
              <h3>Branchez votre agent</h3>
              <p>Créez un jeton dans Milk, puis ajoutez le serveur MCP à Claude Code ou à un autre agent.</p>
              <code>claude mcp add --transport http milk {location.origin}/mcp --header "Authorization: Bearer VOTRE_JETON"</code>
            </li>
            <li>
              <h3>Passez commande</h3>
              <p>Dites ce que l’application doit faire, et pour qui.</p>
              <blockquote>« Fais-nous un planning des congés. Chacun pose ses dates, toute l’équipe voit le mois. »</blockquote>
            </li>
            <li>
              <h3>Goûtez</h3>
              <p>L’agent prépare un aperçu avec ses propres données. Essayez-le et demandez des retouches, la version en
                ligne ne bouge pas.</p>
            </li>
            <li>
              <h3>Servez</h3>
              <p>Publiez, puis choisissez qui y a accès. L’adresse reste la même à chaque nouvelle version.</p>
            </li>
          </ol>
        </section>

        <section className="homemade">
          <Drip />
          <h2>Ou fait maison</h2>
          <p>Milk est open source. Vous pouvez l’installer sur votre serveur, avec les mêmes fonctions qu’ici.</p>
          <div className="links">
            <a href={repository + "/blob/main/docs/quickstart.md#héberger-milk"}>Héberger Milk <ArrowUpRight /></a>
            <a href={repository}>Lire le code <ArrowUpRight /></a>
          </div>
        </section>
      </main>

      <footer>
        <Drip />
        <p className="shout">À table !</p>
        <Start />
        <nav aria-label="Pied de page">
          <a href="/login">Se connecter</a>
          <a href={repository}>GitHub</a>
          <a href={repository + "/blob/main/LICENSE"}>Licence MIT</a>
        </nav>
      </footer>
    </div>
  );
}
