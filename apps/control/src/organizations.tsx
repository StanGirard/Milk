import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Building2, Check, ChevronsUpDown, Pencil, Plus } from "lucide-react";
import { MembershipsSchema, PortalOptionsSchema, type Organization, type PortalOptions } from "../../../packages/core/src/index.js";
import { expectOrganization, leave, request, RequestError, sessionEvents, useAction } from "./api.js";
import { useLoad } from "./panels/api.js";
import { appRoute } from "./routes.js";
import { Brand, Dialog, Failure, Loading } from "./ui.js";

// The installation's options are the same for every panel in this document.
// Undefined while loading, null when the server cannot provide them.
let known: PortalOptions | null | undefined;
let loading: Promise<void> | undefined;

export function loadOptions() {
  return loading ??= request<unknown>("/options").then(
    (result) => { known = PortalOptionsSchema.safeParse(result).data ?? null; },
    () => { loading = undefined; },
  );
}

export function useOptions() {
  const [options, setOptions] = useState(known);
  useEffect(() => {
    if (options) return;
    let mounted = true;
    void loadOptions().then(() => { if (mounted) setOptions(known ?? null); });
    return () => { mounted = false; };
  }, []);
  return options;
}

const selection = MembershipsSchema.transform(({ current, organizations, destination, loginProvider }) => ({
  loginProvider,
  active: organizations.find((org) => org.id === current),
  target: organizations.find((org) => org.id === destination && org.id !== current),
  organizations,
}));

type Selection = ReturnType<typeof selection.parse>;
const Organizations = createContext<Selection | null>(null);

export function useLoginProvider() {
  return useContext(Organizations)?.loginProvider;
}

export function useOrganization() {
  return useContext(Organizations)?.active;
}

async function memberships(signal?: AbortSignal) {
  const link = appRoute(location.pathname.replace(/\/+$/, ""));
  const path = "/organizations" + (link ? "?app=" + encodeURIComponent(link.slug) : "");
  return selection.parse(await request(path, "GET", {}, signal, false));
}

export function OrganizationScope({ children }: { children: ReactNode }) {
  const initial = useLoad(async (signal) => {
    try {
      return await memberships(signal);
    } catch (reason) {
      if (reason instanceof RequestError && reason.status === 404) return null;
      throw reason;
    }
  });
  const [refreshed, setRefreshed] = useState<Selection>();
  const [moved, setMoved] = useState<Selection>();
  const data = refreshed ?? initial.data;
  const shown = data?.active?.id;
  useLayoutEffect(() => {
    expectOrganization(shown);
    return () => expectOrganization();
  }, [shown]);
  // A refusal can mean that another tab switched this session, or that
  // an administrator changed this member's rights. Ask once, then adapt.
  useEffect(() => {
    if (!shown) return;
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      try {
        const latest = await memberships();
        if (latest.active?.id === shown) setRefreshed(latest);
        else setMoved(latest);
      } catch {
        // The refused request already shows its own error.
      }
      checking = false;
    }
    sessionEvents.addEventListener("denied", check);
    return () => sessionEvents.removeEventListener("denied", check);
  }, [shown]);
  if (data === undefined) return <Loading page error={initial.error} retry={initial.retry} />;
  if (data?.target && data.active) return <OpenLinkedApp active={data.active} target={data.target} />;
  return (
    <Organizations.Provider value={data}>
      {children}
      {data?.active && moved?.active && <Moved shown={data.active} selection={moved} />}
    </Organizations.Provider>
  );
}

async function switchTo(id: string) {
  const switched = MembershipsSchema.parse(await request("/organizations/" + encodeURIComponent(id) + "/switch", "POST"));
  if (switched.current !== id) throw new Error();
}

function Moved({ shown, selection }: { shown: Organization; selection: Selection }) {
  const { run, pending, error } = useAction();
  const active = selection.active!;
  return (
    <Dialog title="Organisation changée" busy={pending}>
      <p>Un autre onglet a ouvert <strong>{active.name}</strong>. Cette page affiche encore{" "}
        <strong>{shown.name}</strong> et ne peut plus rien modifier.</p>
      <Failure error={error} />
      <div className="actions">
        {selection.organizations.some((org) => org.id === shown.id) && (
          <button className="button" disabled={pending} onClick={() => run(async () => {
            expectOrganization(active.id);
            await switchTo(shown.id);
            return leave(() => location.reload());
          }, "Changement impossible. Rechargez la page.")}>
            Revenir à {shown.name}
          </button>
        )}
        <button className="button primary" data-autofocus disabled={pending}
          onClick={() => run(() => leave(() => appRoute(location.pathname) ? location.assign("/") : location.reload()), "")}>
          Continuer dans {active.name}
        </button>
      </div>
    </Dialog>
  );
}

function OpenLinkedApp({ active, target }: { active: Organization; target: Organization }) {
  const { run, pending, error } = useAction();
  return (
    <main className="auth">
      <Brand />
      <h1>Changer d’organisation ?</h1>
      <p>Cette application appartient à <strong>{target.name}</strong>.
        Vous êtes dans <strong>{active.name}</strong>.</p>
      <button className="button primary" disabled={pending} onClick={() => run(async () => {
        await switchTo(target.id);
        return leave(() => location.reload());
      }, "L’accès a changé. Rechargez la page pour réessayer.")}>
        Ouvrir dans {target.name}
      </button>
      <Failure error={error} />
      <a className="text-link" href="/">Retour à mes applications</a>
    </main>
  );
}

export async function selectOrganization(path: string, body: object, method = "POST") {
  selection.parse(await request(path, method, body));
  return leave(() => location.replace(method === "PATCH" ? location.pathname : "/"));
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
        <Dialog title={title} busy={pending} stage={mode} close={() => show()}>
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
                <input data-autofocus name="name" maxLength={120} required pattern=".*\S.*" defaultValue={rename ? active.name : ""} />
              </label>
              <div className="actions">
                <button type="button" className="button" disabled={pending} onClick={() => show("list")}>Retour</button>
                <button className="button primary" disabled={pending}>
                  {pending ? "Un instant…" : rename ? "Enregistrer" : "Créer et ouvrir"}</button>
              </div>
            </form>
          )}
          <Failure error={error} />
        </Dialog>
      )}
    </>
  );
}
