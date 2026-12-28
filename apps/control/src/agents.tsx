import { useState } from "react";
import { Bot, PenLine } from "lucide-react";
import { CopyLine } from "./ui.js";

export interface FreshToken {
  id: string;
  name: string;
  token: string;
}

const placeholder = "VOTRE_JETON";
const hidden = "••••••••";
const clients = ["CLI Milk", "Codex", "Claude Code", "Autre client MCP"] as const;

// The token exists in memory only, for as long as this page stays open. The
// page shows it masked while the copied text includes it.
export function ConnectAgent({ fresh, create }: { fresh?: FreshToken; create: () => void }) {
  const [client, setClient] = useState<(typeof clients)[number]>("CLI Milk");
  const endpoint = location.origin + "/mcp";
  const secret = (write: (token: string) => string) => ({
    value: write(fresh?.token ?? placeholder),
    shown: write(fresh ? hidden : placeholder),
  });
  return (
    <div className="agent-layout">
      <section className="connect" aria-labelledby="connect-title">
        <h2 id="connect-title"><Bot />Connecter un agent</h2>
        <div className="switcher" role="group" aria-label="Type d’agent">
          {clients.map((name) => (
            <button key={name} aria-pressed={client === name} onClick={() => setClient(name)}>{name}</button>
          ))}
        </div>
        {client === "CLI Milk" ? (
          <>
            <p>Dans un terminal avec Node.js 22 (dès 22.22) ou 24, installez la CLI puis connectez-la. Elle demande le jeton
              sans l’afficher.</p>
            <CopyLine label="l’installation de la CLI"
              value={`npm install -g ${location.origin}/downloads/milk-cli.tgz`} />
            <CopyLine label="la connexion de la CLI" value={`milk login ${location.origin}`} />
            {fresh && <CopyLine label="le jeton pour la CLI" value={fresh.token} shown={hidden} />}
          </>
        ) : client === "Codex" ? (
          <>
            <p>Dans Bash, exécutez la première commande puis collez le jeton et validez. Il reste dans la variable
              <code> MILK_TOKEN</code> pour ce terminal.</p>
            <CopyLine label="la commande de saisie du jeton" value="read -rs MILK_TOKEN && export MILK_TOKEN" />
            {fresh && <CopyLine label="le jeton pour Codex" value={fresh.token} shown={hidden} />}
            <p>Ajoutez Milk une seule fois. À chaque nouvelle session, chargez la variable avant de lancer Codex.</p>
            <CopyLine label="la commande Codex"
              value={`codex mcp add milk --url ${endpoint} --bearer-token-env-var MILK_TOKEN`} />
            <p><a className="text-link" href="https://developers.openai.com/codex/mcp/" target="_blank" rel="noreferrer">Guide MCP de Codex</a></p>
          </>
        ) : client === "Claude Code" ? (
          <>
            <p>Lancez cette commande dans le dossier de votre projet. Ajoutez <code>--scope user</code> pour utiliser
              Milk dans tous vos projets. Utilisez un terminal sans historique pour éviter d’y enregistrer la clé.</p>
            <CopyLine label="la commande Claude Code" {...secret((token) =>
              `claude mcp add --transport http milk ${endpoint} --header "Authorization: Bearer ${token}"`)} />
          </>
        ) : (
          <>
            <p>Ajoutez ce serveur à la configuration MCP de votre agent. Elle contiendra votre jeton. Gardez-la hors du dépôt.</p>
            <CopyLine label="la configuration MCP" {...secret((token) => JSON.stringify({
              mcpServers: { milk: { type: "http", url: endpoint, headers: { Authorization: "Bearer " + token } } },
            }, null, 2))} />
          </>
        )}
        <p className="hint" role="status">
          {fresh && (client === "Codex" || client === "CLI Milk") ? (
            <>Copiez le jeton <strong>{fresh.name}</strong> séparément. Il disparaîtra dès que vous quitterez cette page.</>
          ) : fresh ? (
            <>Le jeton <strong>{fresh.name}</strong> est inclus dans la copie. Il disparaîtra dès que vous quitterez
              cette page.</>
          ) : client === "CLI Milk" || client === "Codex" ? (
            <>Pas de jeton sous la main ? <button className="text-link" onClick={create}>Créez-en un</button>.</>
          ) : (
            <>Remplacez <code>{placeholder}</code> par un jeton, ou{" "}
              <button className="text-link" onClick={create}>créez-en un</button> pour copier le texte complet.</>
          )}
        </p>
      </section>
      <Brief cli={client === "CLI Milk"} />
    </div>
  );
}

const ideas = {
  "Tableau de bord": "Crée un tableau de bord des ventes de l’équipe, avec chiffre d’affaires, courbe par semaine, filtres et saisie d’une vente. Prépare un relevé quotidien à 8 h, heure de Paris.",
  "Outil interne": "Crée un outil de suivi des prêts de matériel avec photos, recherche, emprunteur, échéance et bouton de retour. Utilise le stockage Milk pour les images.",
  "Rapports": "Crée un journal de projet partagé qui permet de préparer un compte rendu et de l’envoyer aux membres avec Resend. Demande une confirmation avant l’envoi.",
};

function Brief({ cli }: { cli: boolean }) {
  const [purpose, setPurpose] = useState<keyof typeof ideas>("Tableau de bord");
  const [description, setDescription] = useState(ideas[purpose]);
  const intro = cli ? "Utilise la CLI Milk. Lis le guide du projet."
    : "Utilise le serveur MCP Milk. Lis read_guide avant de commencer.";
  const verify = cli
    ? "Vérifie avec milk deploy --dry-run --json. Corrige les erreurs puis prépare un aperçu avec milk deploy --draft --json."
    : "Vérifie tes fichiers avec check_app. Corrige les erreurs puis utilise create_app en mode draft.";
  const prompt = [intro, description.trim(),
    "Utilise le SDK et les composants Milk. Prévois les états vides, les erreurs, le chargement et le mobile. Ne demande aucune clé dans le chat.",
    verify, "Teste le parcours principal. Donne-moi le lien du brouillon, tes résultats et les services à activer. Attends mon accord pour publier ou partager.",
  ].join("\n");
  return (
    <section className="brief" aria-labelledby="brief-title">
      <h2 id="brief-title"><PenLine />Décrire mon application</h2>
      <p>Choisissez un exemple et adaptez la consigne à votre équipe.</p>
      <label>Point de départ
        <select value={purpose} onChange={(event) => {
          const key = event.target.value as keyof typeof ideas;
          setPurpose(key);
          setDescription(ideas[key]);
        }}>
          {Object.keys(ideas).map(idea => <option key={idea}>{idea}</option>)}
        </select>
      </label>
      <label>Votre idée
        <textarea value={description} onChange={event => setDescription(event.currentTarget.value)}
          maxLength={1600} rows={4} />
      </label>
      <small>Ce texte reste dans cet onglet. La consigne demande un brouillon privé.</small>
      {description.trim() && <CopyLine label="la consigne complète" value={prompt} shown={"Consigne pour " + (cli ? "la CLI" : "MCP") + " · " + prompt.length + " caractères"} />}
      <details>
        <summary>Lire la consigne complète</summary>
        <p>{prompt}</p>
      </details>
    </section>
  );
}
