import type { Actor } from "./model.js";

export interface PanelProps {
  user: Actor;
  isAdmin: boolean;
  navigate: (path: string) => void;
  refresh: () => void;
}

export interface StudioProps extends PanelProps {
  slug: string;
}

export interface PlayerProps extends StudioProps {
  previewRevisionId?: string;
}

// Replaced by the feature panels at integration. Never simulate access or data.
function Unavailable({ title, navigate }: Pick<PanelProps, "navigate"> & { title: string }) {
  return (
    <section className="panel">
      <h1>{title}</h1>
      <p>Cette vue est indisponible pour le moment.</p>
      <button className="button" onClick={() => navigate("/")}>
        Mes applications
      </button>
    </section>
  );
}

export function Studio({ slug, navigate }: StudioProps) {
  return <Unavailable title={`Studio · ${slug}`} navigate={navigate} />;
}

export function Connections({ navigate }: PanelProps) {
  return <Unavailable title="Connexions" navigate={navigate} />;
}

export function Player({ slug, previewRevisionId, navigate }: PlayerProps) {
  return <Unavailable title={previewRevisionId ? `Aperçu · ${slug}` : slug} navigate={navigate} />;
}
