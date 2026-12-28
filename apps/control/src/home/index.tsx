import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, ChartNoAxesCombined, Check, Copy, X, Clock, Database, Globe, Mail, Images, KeyRound, FileCheck2, GitBranch, Plug } from "lucide-react";
import { Brand } from "../ui.js";
import { serve } from "./demos.js";
import { Stage, useStudio } from "./stages.js";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "./home.css";

const portal = new URL("./portal.webp", import.meta.url).href;
const repository = "https://github.com/StanGirard/Milk";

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
  [KeyRound, "Comptes et accès", "Un compte Milk pour l’équipe. Les invités reçoivent un lien qui ouvre uniquement l’application choisie."],
  [Database, "Données", "Chaque app a son espace PostgreSQL. Affichez les résultats en direct, par personne ou pour toute l’équipe."],
  [Clock, "Tâches planifiées", "Enregistrez le total des commandes tous les matins ou mettez à jour une table pendant la nuit."],
  [Mail, "E-mails avec Resend", "Choisissez votre domaine d’envoi et votre expéditeur. La clé reste sur le serveur."],
  [Images, "Images et fichiers", "Rangez les fichiers dans Milk ou reliez votre bucket S3. Vous choisissez qui y a accès."],
  [Globe, "Sous-domaines", "Reliez un domaine à votre organisation, puis attribuez une adresse à chaque application."],
  [FileCheck2, "Contrôles du code", "Un script manquant ou une erreur de syntaxe peut bloquer la publication. L’agent reçoit le détail pour corriger."],
  [GitBranch, "Versions", "Essayez un brouillon avec des données à part, publiez-le ou rétablissez une version précédente."],
  [Plug, "Connexions MCP", "Reliez les outils de l’équipe avec le compte de la personne qui les utilise."],
] as const;

function TryDashboard() {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    const stop = serve(frame.current!, "comptoir");
    element.showModal();
    return () => { stop(); element.close(); };
  }, [open]);
  return <>
    <button className="try" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ChartNoAxesCombined />Essayer le tableau de bord
    </button>
    {open && <dialog ref={dialog} className="dashboard-demo" aria-label="Comptoir, démonstration"
      onCancel={event => { event.preventDefault(); setOpen(false); }}>
      <div>
        <span>Comptoir <small>Vos essais s’effacent à la fermeture.</small></span>
        <button type="button" aria-label="Fermer la démonstration" onClick={() => setOpen(false)}><X /></button>
      </div>
      <iframe ref={frame} title="Tableau de bord des ventes" src="/demo/comptoir/index.html" sandbox="allow-scripts" referrerPolicy="no-referrer" />
    </dialog>}
  </>;
}

// A little bit of the dairy's landscape under the first working app.
function Pasture() {
  return (
    <svg className="pasture" aria-hidden="true" viewBox="0 0 1600 183" preserveAspectRatio="none">
      <path fill="#d5e7ee" d="M0 64l40-21 54 28L208 4l82 62 34-21 145 79 70-22 119 42 91-50 47 28 111-47 71 52 50-30 70 27 72-61 36 22 107-78 133 84 54-45 100 19v118H0z" />
      <path fill="#fffdf3" d="M142 43l66-39 51 39-39-15-13 12-10-12-27 21 3-13zm1104 12 67-48 83 52-56-20 1 11-27-19-9 13-9-6-13 12-1-12z" />
      <path fill="#b3d4c7" d="M0 78Q166 22 446 120T932 142T1326 78T1600 110v73H0z" />
      <path fill="#87b989" d="M0 116Q208 66 508 157T1120 138T1600 98v85H0z" />
      <path fill="#548d62" d="M0 121Q114 100 319 159L462 183H0zM966 183Q1444 159 1600 113v70z" />
      <g transform="translate(102,74)">
        <path d="M0 20 18 2 38 20v17H0z" fill="#fff7df" />
        <path d="M38 20h40v17H38z" fill="#f3d09f" />
        <path d="M18 0h44l21 21H36z" fill="#b75232" />
        <path d="M2 21 18 2l19 18" fill="none" stroke="#743628" strokeWidth="4" />
        <path fill="#65443a" d="M12 24h10v13H12zm33 1h6v7h-6zm14 0h6v7h-6z" />
      </g>
      <g fill="#396e5c">{[[42, 122, 1], [66, 116, .77], [211, 121, .6], [232, 127, 1.1], [1467, 147, .8], [1510, 138, 1.25], [1543, 135, 1]].map(([x,y,s]) =>
        <path key={x} transform={`translate(${x},${y}) scale(${s})`} d="M-3 0v-8h-13l9-15h-6l9-16h-5l9-18 9 18H4l9 16H7l9 15H3v8z" />
      )}</g>
    </svg>
  );
}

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
        <nav aria-label="Découvrir Milk">
          <a href="#exemples">Exemples</a>
          <a href="#brancher">Mode d’emploi</a>
          <a href="#services">Services</a>
          <a href={repository}>GitHub <ArrowUpRight /></a>
        </nav>
        <a className="login" href="/login">Se connecter</a>
      </header>
      <main>
        <div ref={root} data-scene={scene}>
          <section className="demo sky">
            <Pasture />
            <div className="words">
              <h1>La brique de base de vos <span>outils internes.</span></h1>
              <p>Un calendrier de congés, un suivi de stock ou un tableau de bord. Décrivez votre idée à votre agent, testez l’app dans Milk et partagez-la avec votre équipe.</p>
              <div className="choices"><Start /><TryDashboard /></div>
            </div>
            <Stage index={0} demo="conges" name="Congés" said="Fais-nous un planning des congés."
              scene={scene} studio={studio} />
          </section>
          <section className="demo rose" id="exemples">
            <div className="words">
              <span className="eyebrow">Vote d’équipe</span>
              <h2>Le déjeuner du jeudi</h2>
              <p>Chacun propose une adresse et vote. Le jeudi suivant, les votes repartent de zéro et les adresses
                restent.</p>
            </div>
            <Stage index={1} demo="dejeuner" name="Déjeuner du jeudi" said="On vote pour le resto du jeudi, une voix par personne."
              scene={scene} studio={studio} />
          </section>
          <section className="demo mint">
            <div className="words">
              <span className="eyebrow">Inventaire partagé</span>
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
              <p>Demandez un brouillon à votre agent, par exemple un suivi des ventes avec un bilan à 8 h.
                Milk vérifie son code. Vous essayez l’application avant de la publier.</p>
            </li>
            <li>
              <h3>Ouvrez-la à l’équipe</h3>
              <p>Choisissez qui y a accès. L’adresse reste la même à chaque nouvelle version.</p>
              <Start />
            </li>
          </ol>
          <figure>
            <img src={portal} width="1888" height="992" loading="lazy"
              alt="Les trois modèles Congés, Déjeuner du jeudi et Stock de l’atelier dans Mes applications." />
            <figcaption>Le portail de votre équipe. Les trois applications de cette page y sont proposées comme modèles.</figcaption>
          </figure>
        </section>

        <section className="included" id="services">
          <h2>Déjà dans la brique</h2>
          <dl>{included.map(([Icon, name, text]) => <div key={name}><dt><Icon />{name}</dt><dd>{text}</dd></div>)}</dl>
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
