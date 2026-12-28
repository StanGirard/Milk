// File names, untouched bytes and the front-end directory all come from the
// selected revision. Only the server can decide which sources are editable.
export type Files = Record<string, string>;
export type Buffers = { code: Files; visual: Files };
export type Snapshot = { contents: Buffers; key?: string; at?: number };
export type History = { past: Snapshot[]; present: Snapshot; future: Snapshot[] };

export const start: History = { past: [], present: { contents: { code: {}, visual: {} } }, future: [] };

export function record(history: History, contents: Buffers, key?: string, at = performance.now()): History {
  const { past, present } = history;
  // Group successive keystrokes, while keeping changes to separate fields independent.
  const merge = key && key === present.key && at - (present.at ?? 0) < 800 && !history.future.length;
  const next = { contents, key, at };
  if (merge) return { past, present: next, future: [] };
  const before = [...past.slice(-39), present];
  // Large sources should not retain 40 full copies. Shared strings in
  // adjacent snapshots count only once against the history budget.
  let room = 12 * 1024 * 1024;
  const seen = new Set<string>();
  let first = before.length;
  for (let i = before.length - 1; i >= 0; i--) {
    const { code, visual } = before[i].contents;
    for (const value of [...Object.values(code), ...Object.values(visual)]) {
      if (!seen.has(value)) { room -= value.length; seen.add(value); }
    }
    if (room < 0 && first !== before.length) break;
    first = i;
  }
  return { past: first ? before.slice(first) : before, present: next, future: [] };
}

export function travel(history: History, direction: "undo" | "redo"): History {
  const { past, present, future } = history;
  if (direction === "undo" && past.length)
    return { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] };
  if (direction === "redo" && future.length)
    return { past: [...past, present], present: future[0], future: future.slice(1) };
  return history;
}

function bytes(value: string) {
  const raw = atob(value);
  const result = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
  return result;
}

export function readText(source: Files): Files {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const result: Files = Object.create(null);
  for (const [file, value] of Object.entries(source)) {
    if (/\.(?:png|jpe?g|gif|ico|webp|woff2?|wasm)$/i.test(file)) continue;
    try {
      const decoded = decoder.decode(bytes(value));
      if (!decoded.includes("\0")) result[file] = decoded;
    } catch { /* The file browser still lists binary files. */ }
  }
  return result;
}

export function encode(value: string) {
  const buffer = new TextEncoder().encode(value);
  let raw = "";
  for (let i = 0; i < buffer.length; i += 0x8000) raw += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  return btoa(raw);
}

// Native textarea values use LF. Preserve the file's line ending and BOM.
export function withBreaks(original: string, value: string) {
  const eol = original.match(/\r\n?|\n/)?.[0] ?? "\n";
  const prefix = original.startsWith("\ufeff") && !value.startsWith("\ufeff") ? "\ufeff" : "";
  return prefix + value.replace(/\r\n?|\n/g, eol);
}

export function changed(original: Files, current: Files): Files {
  return Object.fromEntries(Object.entries(current).filter(([path, text]) => text !== original[path]));
}

export function changesToSend(files: Files): Files {
  return Object.fromEntries(Object.entries(files).map(([path, text]) => [path, encode(text)]));
}
