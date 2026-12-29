import { useState } from "react";
import { ArrowRight, KeyRound, LockKeyhole } from "lucide-react";
import type { ResourceProject, SecretRef } from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { IntegrationEditor, type Setup } from "./IntegrationEditor.js";
import { SecretPicker } from "./Secrets.js";
import { useMutation } from "./shared.js";

export function apiLabel(name: string) {
  const title = (name.replace(/_(API_?KEY|TOKEN|SECRET|KEY)$/, "") || name).replaceAll("_", " ");
  return title.charAt(0) + title.slice(1).toLowerCase();
}

// Saving a key needs only a name and a value. Even when the owner wants
// to set up calls now, the next step receives an opaque reference only.
export function ApiKey({ slug, close, saved, eligible }: Setup & { eligible?: ResourceProject[] }) {
  const [name, rename] = useState("");
  const [selected, choose] = useState<SecretRef>();
  const [existing, remember] = useState("");
  const [connection, configure] = useState<SecretRef>();
  const { busy, run, error } = useMutation();
  if (connection) return <IntegrationEditor slug={slug} provider="http" eligible={eligible} connectors={[]}
    preset={connection} suggestedName={apiLabel(existing || name)} saved={saved}
    close={() => selected ? close() : saved(name + " enregistrée dans Variables et secrets. Aucun appel autorisé.")} />;
  return <Dialog title="Clé API" close={close} busy={busy}>
    <form className="api-editor" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (selected) return configure(selected);
      const next = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "configure";
      const value = String(new FormData(event.currentTarget).get("value") ?? "").trim();
      void run(async () => {
        const { secret } = await call("createSecret", {}, { ...(slug && { app: slug }), name, value, returnRef: true });
        if (next && secret) configure(secret);
        else saved(name + " enregistrée dans Variables et secrets. Cliquez sur « Utiliser » pour autoriser des appels.");
      });
    }}>
      <small className="api-scope">{slug ? "Application · /" + slug : "Organisation"}</small>
      <SecretPicker slug={slug} provider="http" value={selected} onChange={(ref, info) => {
        choose(ref);
        remember(info?.name ?? "");
      }}>
        <label>Nom de la clé
          <input required data-autofocus value={name} onChange={event => rename(event.target.value.toUpperCase())}
            pattern="[A-Z][A-Z0-9_]*" placeholder="LINEAR_API_KEY" maxLength={63} autoCapitalize="characters" spellCheck={false} />
        </label>
        <label>Valeur
          <input required name="value" type="password" autoComplete="new-password" placeholder="Collez votre clé" minLength={1}
            maxLength={4096} autoCapitalize="none" spellCheck={false} />
        </label>
        <small className="api-secret"><LockKeyhole /> Seul le serveur lit cette valeur. Aucun domaine ni endpoint requis pour l’enregistrement.</small>
      </SecretPicker>
      <Failure error={error} />
      {!selected && <button className="button primary" disabled={busy}><KeyRound /> Enregistrer la clé</button>}
      <button className={selected ? "button primary" : "button"} name="configure" disabled={busy}>
        {selected ? "Configurer les appels" : "Enregistrer et configurer les appels"} <ArrowRight />
      </button>
      <small>Les appels sont facultatifs. Vous pourrez choisir un domaine et limiter les endpoints à tout moment.</small>
    </form>
  </Dialog>;
}
