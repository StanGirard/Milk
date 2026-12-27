import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Check, Copy } from "lucide-react";
import { Brand } from "../ui.js";
import { Stage, useStudio } from "./stages.js";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "./home.css";

const portal = new URL("./portal.webp", import.meta.url).href;
const repository = "https://github.com/StanGirard/Milk";

// The headline is part of the picture. Give its font a moment to arrive.
export async function lettering() {
  await Promise.race([
    document.fonts.load('800 1em "Bricolage Grotesque Variable"').catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 1200)),
  ]);
}

function Start({ children = "Créer mon organisation" }: { children?: ReactNode }) {
  return <a className="start" href="/register">{children} <ArrowRight /></a>;
}

function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="command">
      <code>{children}</code>
      <button
        aria-label={copied ? "Copié" : "Copier la commande"}
        onClick={() => navigator.clipboard.writeText(children).then(() => setCopied(true), () => {})}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  );
}

const included = [
  ["Les comptes", "Vous invitez l’équipe une fois. Chaque application reconnaît les personnes connectées."],
  ["Les accès", "Une application est privée au départ. Vous l’ouvrez à toute l’équipe ou à quelques personnes."],
  ["Les données", "Chaque application a sa base PostgreSQL. Une table est partagée ou personnelle, au choix."],
  ["L’aperçu", "Une retouche passe d’abord par une version d’essai, avec ses propres données. Vous validez."],
  ["Le retour en arrière", "Chaque version publiée est gardée. Vous pouvez remettre une ancienne en ligne à tout moment."],
  ["Les connexions", "Une application peut appeler vos outils par MCP, avec le compte de la personne qui l’utilise."],
];

// Browser bars take the colour of the page behind them.
function useSkyBars() {
  useEffect(() => {
    const bars = [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")];
    const colors = bars.map(bar => bar.content);
    for (const bar of bars) bar.content = "#b5d5f5";
    return () => bars.forEach((bar, i) => { bar.content = colors[i]!; });
  }, []);
}

export default function Home() {
  useSkyBars();
  const { root, studio, scene } = useStudio();
  return (
    <div className="home">
      <title>Milk · La brique de base de vos outils internes</title>
      <a className="skip" href="#brancher">Aller au contenu</a>
      <header>
        <Brand href="/" />
        <a className="login" href="/login">Se connecter</a>
      </header>
      <main>
        <div ref={root} data-scene={scene}>
          <section className="demo sky">
            <div className="words">
              <h1>La brique de base de vos outils internes.</h1>
              <p>Dites à Claude Code, à Codex ou à un autre agent ce qui manque à l’équipe. Milk met l’application en
                ligne, avec les comptes, les accès et la base de données.</p>
              <Start />
            </div>
            <Stage index={0} demo="conges" name="Congés" said="Fais-nous un planning des congés."
              scene={scene} studio={studio} />
          </section>
          <section className="demo rose">
            <div className="words">
              <h2>Le déjeuner du jeudi</h2>
              <p>Chacun propose une adresse et vote. Le jeudi suivant, les votes repartent de zéro et les adresses
                restent.</p>
            </div>
            <Stage index={1} demo="dejeuner" name="Déjeuner du jeudi" said="On vote pour le resto du jeudi, une voix par personne."
              scene={scene} studio={studio} />
          </section>
          <section className="demo mint">
            <div className="words">
              <h2>Le stock de l’atelier</h2>
              <p>Un clic quand on prend une pièce. L’application garde qui a pris quoi et montre ce qu’il faut
                commander.</p>
            </div>
            <Stage index={2} demo="stock" name="Stock de l’atelier" said="Compte les pièces de l’atelier vélo et signale ce qui manque."
              scene={scene} studio={studio} />
          </section>
        </div>

        <section className="begin" id="brancher" tabIndex={-1}>
          <h2>La vôtre commence par une phrase.</h2>
          <ol>
            <li>
              <h3>Branchez votre agent</h3>
              <p>Créez votre organisation, puis un jeton. Cette commande ajoute Milk à Claude Code. Tout agent
                compatible MCP convient.</p>
              <Command>{`claude mcp add --transport http milk ${location.origin}/mcp --header "Authorization: Bearer VOTRE_JETON"`}</Command>
            </li>
            <li>
              <h3>Dites ce qu’il vous faut</h3>
              <p>L’agent écrit l’application et la met en ligne pour vous seul. Demandez des retouches, il prépare un
                aperçu avant de remplacer la version en ligne.</p>
            </li>
            <li>
              <h3>Ouvrez-la à l’équipe</h3>
              <p>Choisissez qui y a accès. L’adresse reste la même à chaque nouvelle version.</p>
              <Start />
            </li>
          </ol>
          <figure>
            <img src={portal} width="1888" height="992" loading="lazy"
              alt="Le portail Milk : la page Mes applications, avec Congés, Déjeuner du jeudi et Stock de l’atelier." />
            <figcaption>Le portail de votre équipe. Les trois applications de cette page y sont proposées comme modèles.</figcaption>
          </figure>
        </section>

        <section className="included">
          <h2>Déjà dans la brique</h2>
          <dl>{included.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
        </section>

        <section className="host">
          <div>
            <h2>Chez nous ou chez vous</h2>
            <p>Milk est open source, sous licence MIT. Installé sur votre serveur, il fait exactement la même chose
              qu’ici.</p>
          </div>
          <div className="links">
            <a href={repository + "/blob/main/docs/quickstart.md#héberger-milk"}>Installer Milk <ArrowUpRight /></a>
            <a href={repository}>Lire le code <ArrowUpRight /></a>
          </div>
        </section>
      </main>

      <footer>
        <Brand />
        <nav aria-label="Pied de page">
          <a href="/login">Se connecter</a>
          <a href={repository}>GitHub</a>
          <a href={repository + "/blob/main/LICENSE"}>Licence MIT</a>
        </nav>
      </footer>
    </div>
  );
}
