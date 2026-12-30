import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, ArrowDown, ArrowLeftRight, ChevronDown, Menu, Play, PanelsTopLeft, FileCode2, Check, Copy, X, Clock, Database, Globe, Mail, Images, KeyRound, FileCheck2, GitBranch, Plug } from "lucide-react";
import { Brand } from "../ui.js";
import { serve } from "./demos.js";
import { Stage, useStudio } from "./stages.js";
import { Calendar, Lunch, Parcel } from "./vignettes.js";
import prairie from "./prairie.avif";
import mobile from "./prairie-mobile.avif";
import delivery from "./tournee.avif";
import portal from "./portal.webp";
import "./home.css";

const repository = "https://github.com/StanGirard/Milk";

function Start({ children = "Créer mon organisation" }: { children?: ReactNode }) {
  return <a className="start" href="/register">{children} <ArrowRight /></a>;
}

function Command({ children }: { children: string }) {
  const [feedback, setFeedback] = useState("");
  const copied = feedback === "Copié";
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), copied ? 2000 : 6000);
    return () => clearTimeout(timer);
  }, [copied, feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      setFeedback("Copié");
    } catch {
      setFeedback("Sélectionnez la commande pour la copier manuellement.");
    }
  }
  return (
    <div className="command">
      <code>{children}</code>
      <button type="button" aria-label="Copier la commande" onClick={copy}>
        {copied ? <Check /> : <Copy />}
      </button>
      <small role="status">{feedback}</small>
    </div>
  );
}

const services = [
  { title: "Création et publication", items: [
    [PanelsTopLeft, "Composants connectés", "Votre agent relie tableaux, graphiques et fiches à vos données. Choisissez les couleurs, la typographie et la mise en page de chaque app."],
    [FileCheck2, "Contrôles du code", "Un script manquant ou une erreur de syntaxe peut bloquer la publication. L’agent reçoit le détail pour corriger."],
    [GitBranch, "Versions", "Essayez un brouillon avec des données à part, publiez-le ou rétablissez une version précédente."],
  ] },
  { title: "Données et stockage", items: [
    [Database, "Données", "Chaque app a son espace PostgreSQL. Affichez les résultats en direct, par personne ou pour toute l’équipe."],
    [Images, "Images et fichiers", "Rangez les fichiers dans Milk ou reliez votre bucket S3. Vous choisissez qui y a accès."],
    [ArrowLeftRight, "Entre applications", "Un tableau de bord peut recevoir le total des ventes d’une autre app, sans avoir accès au détail des commandes."],
  ] },
  { title: "Accès et partage", items: [
    [KeyRound, "Comptes et accès", "Un compte Milk pour l’équipe. Les invités reçoivent un lien qui ouvre uniquement l’application choisie."],
    [Globe, "Sous-domaines", "Reliez un domaine à votre organisation, puis attribuez une adresse à chaque application."],
    [Mail, "E-mails avec Resend", "Choisissez votre domaine d’envoi et votre expéditeur. La clé reste sur le serveur."],
  ] },
  { title: "Automatisations et API", items: [
    [Clock, "Tâches planifiées", "Enregistrez le total des commandes tous les matins ou mettez à jour une table pendant la nuit."],
    [Plug, "Stripe et Slack", "Relevez le solde d’un compte Stripe ou préparez un bilan à partager sur le canal Slack de l’équipe."],
    [FileCode2, "API sur mesure", "Enregistrez une clé une fois et choisissez les appels à faire dans votre code."],
  ] },
] as const;

function TryDashboard() {
  const [open, setOpen] = useState(false);
  const launch = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    const stop = serve(frame.current!, "comptoir");
    element.showModal();
    return () => { stop(); element.close(); launch.current?.focus({ preventScroll: true }); };
  }, [open]);
  return <>
    <button ref={launch} className="try" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <span><Play fill="currentColor" /></span> Essayer la démo
    </button>
    {open && <dialog ref={dialog} className="dashboard-demo" aria-label="Comptoir, démonstration"
      onCancel={event => { event.preventDefault(); setOpen(false); }}>
      <div>
        <span>Comptoir <small>Vos essais s’effacent à la fermeture.</small></span>
        <a href="/register?modele=comptoir">Utiliser ce modèle <ArrowRight /></a>
        <button type="button" autoFocus aria-label="Fermer la démonstration" onClick={() => setOpen(false)}><X /></button>
      </div>
      <iframe ref={frame} title="Tableau de bord des ventes" src="/demo/comptoir/index.html" sandbox="allow-scripts" referrerPolicy="no-referrer" />
    </dialog>}
  </>;
}

function Header() {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  return (
    <header onKeyDown={event => {
      if (event.key === "Escape" && open) { setOpen(false); menu.current?.focus(); }
    }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <Brand href="/" />
      <button className="menu-toggle" aria-controls="milk-links" aria-expanded={open} ref={menu}
        aria-label={open ? "Fermer le menu" : "Ouvrir le menu"} onClick={() => setOpen(!open)}>
        {open ? <X /> : <Menu />}
      </button>
      <nav id="milk-links" data-open={open} aria-label="Découvrir Milk" onClick={() => setOpen(false)}>
        <a href="#exemples">Exemples</a>
        <a href="#brancher">Mode d’emploi</a>
        <a href="#services">Services</a>
        <a href={repository}>GitHub <ArrowUpRight /></a>
      </nav>
      <a className="login" href="/login">Se connecter <ArrowRight /></a>
    </header>
  );
}

function Hero({ deferPoster }: { deferPoster: boolean }) {
  return (
    <section className="print-hero" aria-labelledby="headline">
      <picture>
        <source media="(max-width: 719px)" srcSet={mobile} />
        <img src={prairie} loading={deferPoster ? "lazy" : "eager"} width="1774" height="887" fetchPriority="high"
          alt="Une petite laiterie en forme de brique de lait fabrique des applications dans les Alpes." />
      </picture>
      <div className="intro">
        <h1 id="headline" tabIndex={-1}>
          Une brique.<br />Mille <span>outils<i>.</i><svg aria-hidden="true" viewBox="0 0 260 22" preserveAspectRatio="none">
            <path d="M2 14Q96 -4 222 4L258 9 250 11Q135 7 22 20L30 17 2 19Z" />
          </svg></span>
        </h1>
        <p>Partez d’un modèle ou décrivez votre idée à votre agent IA. Milk héberge vos applications internes et les partage avec votre équipe.</p>
        <div className="choices"><Start /><TryDashboard /></div>
      </div>
    </section>
  );
}

const examples = [
  { demo: "conges", name: "Congés", Icon: Calendar, color: "sky",
    said: "Fais-nous un planning des congés.", title: "Qui part en vacances ?",
    body: "Posez un jour de congé. Tout le monde voit qui sera là, chacun garde la main sur ses propres dates." },
  { demo: "dejeuner", name: "Déjeuner du jeudi", Icon: Lunch, color: "rose",
    said: "On vote pour le resto du jeudi, une voix par personne.", title: "On mange où jeudi ?",
    body: "Proposez une adresse et votez pour votre préférée. Le jeudi suivant, les votes repartent de zéro et les adresses restent." },
  { demo: "stock", name: "Stock de l’atelier", Icon: Parcel, color: "mint",
    said: "Compte les pièces de l’atelier vélo et signale ce qui manque.", title: "Il reste de l’huile ?",
    body: "Prenez une pièce en rayon. Le stock s’ajuste et la liste des pièces à commander se met à jour." },
] as const;

function Examples() {
  const { root, studio, scene } = useStudio();
  const deck = useRef<HTMLDivElement>(null);
  // Keep the full catalogue accessible in the server document.
  const [selected, select] = useState<number>();
  useLayoutEffect(() => { select(0); }, []);
  return (
    <section className="tasting" id="exemples" tabIndex={-1} aria-label="Applications à essayer" ref={root} data-scene={scene}>
      <nav aria-label="Choisir une application">
        <a className="down" href="#exemples"><ArrowDown /> À vous d’essayer</a>
        {examples.map(({ name, Icon, demo, color }, i) => <button className={color} key={demo} aria-pressed={i === (selected ?? 0)}
          aria-controls={"example-" + demo} onClick={() => {
            const row = deck.current!;
            const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
            row.scrollTo({ left: i * row.clientWidth, behavior });
            root.current?.scrollIntoView({ block: "start", behavior });
          }}>
          <Icon /><span>{name.split(" ")[0]}<span>{name.slice(name.split(" ")[0].length)}</span></span>
        </button>)}
      </nav>
      <div className="examples" ref={deck} onScroll={event => {
        const { scrollLeft, clientWidth } = event.currentTarget;
        select(Math.max(0, Math.min(examples.length - 1, Math.round(scrollLeft / clientWidth))));
      }}>
        {examples.map(({ demo, color, name, title, said, body }, i) => (
          <section className={"demo " + color} id={"example-" + demo} inert={selected !== undefined && i !== selected} key={demo} aria-label={name}>
            <div className="words">
              <span className="imprint"><i aria-hidden="true" /> {name}</span>
              <h2>{title}</h2>
              <p>{body}</p>
              <a className="use-model" href={"/register?modele=" + demo}>Créer mon {demo === "conges" ? "planning" : demo === "dejeuner" ? "sondage" : "inventaire"} <ArrowRight /></a>
            </div>
            <Stage index={i} demo={demo} name={name} said={said} scene={scene} studio={studio} />
          </section>
        ))}
      </div>
    </section>
  );
}

// Browser bars match the paper at the top of the poster.
function useSkyBars() {
  useEffect(() => {
    const bars = [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")];
    const colors = bars.map(bar => bar.content);
    for (const bar of bars) bar.content = "#fff6e2";
    return () => bars.forEach((bar, i) => { bar.content = colors[i]!; });
  }, []);
}

export default function Home({ origin = location.origin, deferPoster = false }: { origin?: string; deferPoster?: boolean }) {
  useSkyBars();
  return (
    <div className="home">
      <title>Milk · Vos applications internes, faites maison</title>
      <a className="skip" href="#headline">Aller au contenu</a>
      <Header />
      <main>
        <Hero deferPoster={deferPoster} />
        <Examples />

        <section className="begin" id="brancher" tabIndex={-1}>
          <div className="recipe">
            <span className="imprint"><i aria-hidden="true" /> Mode d’emploi</span>
            <h2>Votre application en trois étapes.</h2>
            <ol>
              <li>
                <h3>Choisissez votre point de départ</h3>
                <p>Dans le Studio, choisissez un modèle ou une page vierge. Pour travailler en local, installez la CLI Milk.</p>
                <Command>{`npm install -g ${origin}/downloads/milk-cli.tgz`}</Command>
              </li>
              <li>
                <h3>Essayez un brouillon</h3>
                <p>Demandez à votre agent d’ajouter un champ ou un graphique. Testez ses changements sur des données séparées.</p>
              </li>
              <li>
                <h3>Ouvrez l’app à votre équipe</h3>
                <p>Gardez la connexion Milk pour votre équipe ou ouvrez le site au public en lecture seule. L’adresse reste la même.</p>
              </li>
            </ol>
          </div>
          <figure>
            <div className="awning" aria-hidden="true" />
            <img src={portal} width="1888" height="992" loading="lazy"
              alt="Le portail Mes applications avec les modèles Congés, Déjeuner du jeudi et Stock de l’atelier." />
            <figcaption>Toutes les applications de l’équipe au même endroit.</figcaption>
          </figure>
        </section>

        <section className="included" id="services" tabIndex={-1}>
          <div>
            <span className="imprint"><i aria-hidden="true" /> Services</span>
            <h2>Déjà dans <br />la brique.</h2>
          </div>
          <div className="service-groups">
            {services.map(({ title, items }, index) => (
              <details key={title} open={index === 0}>
                <summary>{title}<ChevronDown /></summary>
                <dl>{items.map(([Icon, name, text]) =>
                  <div key={name}><dt><Icon />{name}</dt><dd>{text}</dd></div>
                )}</dl>
              </details>
            ))}
          </div>
        </section>

        <section className="host">
          <img src={delivery} width="1983" height="793" alt="" loading="lazy" />
          <div className="last">
            <h2>Chez nous<br />ou chez vous.</h2>
            <p>Utilisez Milk ici ou installez-le sur votre serveur. Le code est ouvert sous licence MIT.</p>
            <div className="links">
              <Start />
              <a href={repository + "/blob/main/docs/quickstart.md#héberger-milk"}>Installer Milk <ArrowUpRight /></a>
            </div>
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
