// Optional React 19 entry. Keep the SDK and the actual controls in the
// player. React attaches native custom-event listeners to the elements.
import { createElement, type ReactElement, type ReactNode, type CSSProperties } from "react";

type PanelProps = {
  label?: string;
  tone?: "blue" | "green" | "purple" | "orange";
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
};
type TableProps = PanelProps & { table: string; live?: boolean };
type Period = "7d" | "30d" | "90d";
type Measurement = TableProps & { format?: "number" | "eur" | "cents" | "percent"; job?: string } &
  ({ staleAfter?: number; freshness?: never } | { staleAfter?: never; freshness?: number });
type Operation = "sum" | "avg" | "min" | "max" | "latest";
export type MilkMetricProps = Measurement & (
  { column: string; operation: "latest"; period?: Period; compare?: boolean } |
  (({ column: string; operation: Operation } | { column?: never; operation: "count" }) &
   ({ period: Period; compare?: boolean } | { period?: never; compare?: false }))
);
export type MilkTrendProps = Measurement & { column: string } & (
  { period: Period; operation?: Operation; points?: never } |
  { period?: never; operation?: never; points?: number }
);
export type MilkRow = { table: string; id: string; row: Record<string, string | number | boolean | null> };
export type MilkTableProps = TableProps & {
  columns?: string; labels?: string; detail?: string; pageSize?: number; rowAction?: string;
  onRow?: (event: CustomEvent<MilkRow>) => void;
};
export type MilkFile = { id: string; name: string; type: string; size: number; createdAt: string };
export type MilkDocumentsProps = PanelProps & {
  visibility?: "personal" | "team"; upload?: boolean; selectable?: boolean;
  onFile?: (event: CustomEvent<MilkFile>) => void;
  onUpload?: (event: CustomEvent<MilkFile>) => void;
};

// React omits false boolean attributes on custom elements. A scoped job is
// live by default, so an explicit opt-out must reach the SDK as a string.
function measurementProps({ staleAfter, live, ...props }: MilkMetricProps | MilkTrendProps) {
  return { ...props, "stale-after": staleAfter, live: live === false ? "false" : live };
}
export function MilkMetric(props: MilkMetricProps): ReactElement {
  return createElement<ReturnType<typeof measurementProps>>("milk-metric", measurementProps(props));
}
export function MilkTrend(props: MilkTrendProps): ReactElement {
  return createElement<ReturnType<typeof measurementProps>>("milk-trend", measurementProps(props));
}
export function MilkTable({ pageSize, rowAction, onRow, ...props }: MilkTableProps): ReactElement {
  return createElement("milk-table", { ...props, "page-size": pageSize,
    "row-action": rowAction ?? (onRow ? "Ouvrir" : undefined), "onmilk-row": onRow });
}
export function MilkDocuments({ onFile, onUpload, selectable, ...props }: MilkDocumentsProps): ReactElement {
  return createElement("milk-documents", { ...props, selectable: selectable ?? !!onFile,
    "onmilk-upload": onUpload, "onmilk-file": onFile });
}
