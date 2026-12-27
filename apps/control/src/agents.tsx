import { useState } from "react";
import { CopyLine } from "./ui.js";

export interface FreshToken {
  id: string;
  name: string;
  token: string;
}

const placeholder = "VOTRE_JETON";
const hidden = "••••••••";
const clients = ["CLI Milk", "Claude Code", "Autre client MCP"] as const;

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
    <section className="connect" aria-labelledby="connect-title">
      <h2 id="connect-title">Connecter un agent</h2>
      <div className="switcher" role="group" aria-label="Type d’agent">
        {clients.map((name) => (
          <button key={name} aria-pressed={client === name} onClick={() => setClient(name)}>{name}</button>
        ))}
      </div>
      {client === "CLI Milk" ? (
        <>
          <p>Dans un terminal avec Node.js 22 ou 24, installez la CLI puis connectez-la. Elle demande le jeton
            sans l’afficher.</p>
          <CopyLine label="l’installation de la CLI"
            value={`npm install -g ${location.origin}/downloads/milk-cli.tgz`} />
          <CopyLine label="la connexion de la CLI" value={`milk login ${location.origin}`} />
          {fresh && <CopyLine label="le jeton pour la CLI" value={fresh.token} shown={hidden} />}
        </>
      ) : client === "Claude Code" ? (
        <>
          <p>Lancez cette commande dans le dossier de votre projet. Ajoutez <code>--scope user</code> pour utiliser
            Milk dans tous vos projets.</p>
          <CopyLine label="la commande Claude Code" {...secret((token) =>
            `claude mcp add --transport http milk ${endpoint} --header "Authorization: Bearer ${token}"`)} />
        </>
      ) : (
        <>
          <p>Ajoutez ce serveur à la configuration MCP de votre agent. Elle contiendra votre jeton : ne la publiez
            pas dans un dépôt.</p>
          <CopyLine label="la configuration MCP" {...secret((token) => JSON.stringify({
            mcpServers: { milk: { type: "http", url: endpoint, headers: { Authorization: "Bearer " + token } } },
          }, null, 2))} />
        </>
      )}
      <p className="hint" role="status">
        {fresh ? (
          <>Le jeton <strong>{fresh.name}</strong> est inclus dans la copie. Il disparaîtra dès que vous quitterez
            cette page.</>
        ) : client === "CLI Milk" ? (
          <>Pas de jeton sous la main ? <button className="text-link" onClick={create}>Créez-en un</button>.</>
        ) : (
          <>Remplacez <code>{placeholder}</code> par un jeton, ou{" "}
            <button className="text-link" onClick={create}>créez-en un</button> pour copier le texte complet.</>
        )}
      </p>
    </section>
  );
}
