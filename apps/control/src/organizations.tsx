import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { Building2, Check, ChevronsUpDown, Pencil, Plus } from "lucide-react";
import { z } from "zod";
import { expectOrganization, request, RequestError, useAction, useResource } from "./api.js";
import { useLoad } from "./panels/api.js";
import { Dialog, Failure, Loading } from "./ui.js";

const options = z.object({
  signup: z.boolean(), google: z.boolean(), email: z.boolean(), domains: z.boolean(),
});

export function useOptions() {
  const { data } = useResource<unknown>("/options");
  return options.safeParse(data).data;
}

const organization = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(1),
  isAdmin: z.boolean(),
});
const selection = z.object({
  current: z.string(),
  organizations: z.array(organization),
}).transform(({ current, organizations }) => ({
  active: organizations.find((org) => org.id === current),
  organizations,
})).refine(({ active }) => !!active);

const Organizations = createContext<z.infer<typeof selection> | null>(null);

export function useOrganization() {
  return useContext(Organizations)?.active;
}

export function OrganizationScope({ children }: { children: ReactNode }) {
  const { data, error, retry } = useLoad(async (signal) => {
    try {
      return selection.parse(await request("/organizations", "GET", {}, signal));
    } catch (reason) {
      if (reason instanceof RequestError && reason.status === 404) return null;
      throw reason;
    }
  });
  useLayoutEffect(() => {
    expectOrganization(data?.active?.id);
    return () => expectOrganization();
  }, [data]);
  if (data === undefined) return <Loading error={error} retry={retry} />;
  return <Organizations.Provider value={data}>{children}</Organizations.Provider>;
}

export async function selectOrganization(path: string, body: object, method = "POST") {
  selection.parse(await request(path, method, body));
  location.replace(method === "PATCH" ? location.pathname : "/");
}

export function OrganizationSwitcher() {
  const context = useContext(Organizations);
  const [mode, setMode] = useState<"list" | "create" | "rename">();
  const { pending, error, run, clearError } = useAction();
  if (!context?.active) return null;
  const { active, organizations } = context;
  const rename = mode === "rename";
  const title = mode === "list" ? "Mes organisations" : rename ? "Renommer l’organisation" : "Nouvelle organisation";
  function show(next?: typeof mode) {
    clearError();
    setMode(next);
  }
  return (
    <>
      <button className="button organization" aria-label={`Organisation active · ${active.name}`}
        aria-haspopup="dialog" onClick={() => show("list")}>
        <Building2 /><span>{active.name}</span><ChevronsUpDown />
      </button>
      {mode && (
        <Dialog title={title} busy={pending} close={() => show()}>
          {mode === "list" ? (
            <div className="stack">
              <div className="org-list">
                {organizations.map((org) => (
                  <button key={org.id} className="row" aria-current={org === active}
                    disabled={pending || org === active}
                    onClick={() => run(() => selectOrganization(
                      `/organizations/${encodeURIComponent(org.id)}/switch`, {},
                    ), "Changement impossible. Actualisez la page pour vérifier vos accès.")}>
                    <span>{org.name}<small>{org.isAdmin ? "Administration" : "Membre"}</small></span>
                    {org === active && <Check />}
                  </button>
                ))}
              </div>
              {active.isAdmin && (
                <button className="button" disabled={pending} onClick={() => show("rename")}>
                  <Pencil />Renommer {active.name}
                </button>
              )}
              <button className="button primary" disabled={pending} onClick={() => show("create")}>
                <Plus />Créer une organisation
              </button>
            </div>
          ) : (
            <form onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get("name")).trim();
              void run(() => rename
                ? selectOrganization("/organizations/" + encodeURIComponent(active.id), { name }, "PATCH")
                : selectOrganization("/organizations", { name }),
                "Vérifiez le nom et vos droits, puis réessayez.");
            }}>
              <p>{rename ? "Le nouveau nom sera visible par tous les membres."
                : "Vous administrerez ce nouvel espace. Ses applications et ses membres seront séparés de l’espace actuel."}</p>
              <label>Nom de l’organisation
                <input name="name" maxLength={120} required pattern=".*\S.*" defaultValue={rename ? active.name : ""} />
              </label>
              <div className="actions">
                <button type="button" className="button" disabled={pending} onClick={() => show("list")}>Retour</button>
                <button className="button primary" disabled={pending}>{rename ? "Enregistrer" : "Créer et ouvrir"}</button>
              </div>
            </form>
          )}
          <Failure error={error} />
        </Dialog>
      )}
    </>
  );
}
