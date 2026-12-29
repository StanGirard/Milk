import { Terminal } from "lucide-react";
import { CopyLine } from "./ui.js";

export interface FreshToken {
  id: string;
  name: string;
  token: string;
}

export function CliSetup({ fresh, create }: { fresh?: FreshToken; create: () => void }) {
  return (
    <div className="cli-layout">
      <section aria-labelledby="connect-title">
        <h2 id="connect-title"><Terminal />Installer la CLI</h2>
        <p>Dans un terminal avec Node.js 22 (dès 22.22) ou 24, installez la CLI puis connectez-la. Elle demande le jeton sans l’afficher.</p>
        <CopyLine label="l’installation de la CLI" value={`npm install -g ${location.origin}/downloads/milk-cli.tgz`} />
        <CopyLine label="la connexion de la CLI" value={`milk login ${location.origin}`} />
        {fresh && <CopyLine label="le jeton pour la CLI" value={fresh.token} shown="••••••••" />}
        <p className="hint" role="status">{fresh
          ? <>Copiez le jeton <strong>{fresh.name}</strong> maintenant. Il disparaîtra dès que vous quitterez cette page.</>
          : <>Pas de jeton sous la main ? <button className="text-link" onClick={create}>Créez-en un</button>.</>}
        </p>
      </section>
      <section aria-labelledby="cli-draft">
        <h2 id="cli-draft">Votre premier brouillon</h2>
        <p>Initialisez une application, vérifiez les fichiers puis envoyez une version de test au Studio.</p>
        <CopyLine label="la création du projet" value="milk init mon-app --design" />
        <CopyLine label="la vérification du projet" value={"cd mon-app\nmilk deploy --dry-run --json"} />
        <CopyLine label="l’envoi du brouillon" value="milk deploy --draft --json" />
      </section>
    </div>
  );
}
