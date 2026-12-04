import { Plus, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { type Chip, chipLabel, groupByKind, KIND_SINGULAR, KINDS, removeChip, type ScopeKind, type ScopeTerm, suggestTerms, upsertChip } from "./model";

/**
 * Scope chips (FR-44): grouped by kind, with autocomplete from the vocabulary, a version picker and an
 * include / leave-out choice. Hovering a chip lists its built-ins. A name that is not in the vocabulary can be
 * added as a new term when `onCreateTerm` is given.
 */
export function ScopeChipEditor({
  label,
  chips,
  onChange,
  terms,
  disabled,
  modes = ["include", "exclude"],
  onCreateTerm,
  hint,
}: {
  label: string;
  chips: Chip[];
  onChange: (chips: Chip[]) => void;
  terms: ScopeTerm[];
  disabled?: boolean;
  /** Which modes the add row offers (a test may only leave out, or pin a version of what it inherits). */
  modes?: ("include" | "exclude")[];
  onCreateTerm?: (t: { name: string; kind: ScopeKind }) => Promise<ScopeTerm>;
  hint?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"include" | "exclude">(modes[0]!);
  const [active, setActive] = useState(0);
  const [newKind, setNewKind] = useState<ScopeKind>("library");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const byId = useMemo(() => new Map(terms.map((t) => [t.id, t])), [terms]);
  const chosen = useMemo(() => new Set(chips.map((c) => c.term_id)), [chips]);
  const suggestions = suggestTerms(terms, query, chosen);
  const exact = terms.some((t) => [t.name, ...t.aliases].some((n) => n.toLowerCase() === query.trim().toLowerCase()));
  const open = query.trim().length > 0 && suggestions.length > 0;
  const listId = `${id}-list`;

  const add = (t: ScopeTerm) => {
    onChange(upsertChip(chips, { term_id: t.id, name: t.name, kind: t.kind, mode, version: null, note: "" }));
    setQuery("");
    setActive(0);
  };

  const create = async () => {
    if (!onCreateTerm) return;
    setCreating(true);
    setCreateError(null);
    try {
      add(await onCreateTerm({ name: query.trim(), kind: newKind }));
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "Could not add the term.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="grid gap-3" role="group" aria-labelledby={`${id}-label`}>
      <div>
        <h4 id={`${id}-label`} className="text-sm font-medium">
          {label}
        </h4>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>

      {chips.length === 0 ? (
        <p className="text-sm text-muted-foreground">No chips yet.</p>
      ) : (
        groupByKind(chips).map((g) => (
          <div key={g.kind} className="grid gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">{g.label}</p>
            <ul className="flex flex-wrap gap-2">
              {g.items.map((c) => {
                const term = byId.get(c.term_id);
                const builtins = term?.builtins ?? [];
                return (
                  <li
                    key={c.term_id}
                    title={builtins.length ? `Built in: ${builtins.join(", ")}` : undefined}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-3 text-sm",
                      c.mode === "exclude" ? "border-dashed text-muted-foreground" : "bg-secondary text-secondary-foreground",
                    )}
                  >
                    {c.mode === "exclude" && <span className="text-xs">Leave out:</span>}
                    <span className={cn(c.mode === "exclude" && "line-through decoration-1")}>{chipLabel(c)}</span>
                    {term?.status === "draft" && <span className="text-xs text-muted-foreground">(draft)</span>}
                    {c.mode === "include" && term && term.versions.length > 0 && (
                      <select
                        aria-label={`Version of ${c.name}`}
                        className="rounded border-none bg-transparent text-xs outline-none focus-visible:outline-2 focus-visible:outline-ring"
                        value={c.version ?? ""}
                        disabled={disabled}
                        onChange={(e) => onChange(upsertChip(chips, { ...c, version: e.target.value || null }))}
                      >
                        <option value="">any version</option>
                        {term.versions.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    )}
                    {!disabled && (
                      <Button type="button" variant="ghost" size="icon-sm" className="size-6 rounded-full" aria-label={`Remove ${chipLabel(c)}`} onClick={() => onChange(removeChip(chips, c.term_id))}>
                        <X aria-hidden />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}

      {!disabled && (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <div className="relative grid gap-1.5">
            <Label htmlFor={`${id}-input`}>Add a chip</Label>
            <Input
              id={`${id}-input`}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={listId}
              aria-activedescendant={open ? `${id}-opt-${active}` : undefined}
              autoComplete="off"
              placeholder="e.g. React, useReducer, Redux"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
                setCreateError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && open) {
                  e.preventDefault();
                  setActive((a) => Math.min(a + 1, suggestions.length - 1));
                } else if (e.key === "ArrowUp" && open) {
                  e.preventDefault();
                  setActive((a) => Math.max(a - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (open && suggestions[active]) add(suggestions[active]!);
                } else if (e.key === "Escape" && query) {
                  // Close the suggestions (clear the text) only; a surrounding dialog stays open.
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {open && (
              <ul id={listId} role="listbox" aria-label="Suggestions" className="absolute top-full z-10 mt-1 w-full overflow-hidden rounded-md border bg-popover shadow-md">
                {suggestions.map((t, i) => (
                  <li
                    key={t.id}
                    id={`${id}-opt-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className={cn("cursor-pointer px-3 py-1.5 text-sm", i === active && "bg-accent text-accent-foreground")}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      add(t);
                    }}
                  >
                    {t.name}
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      · {KIND_SINGULAR[t.kind]}
                      {t.parent_name ? ` · ${t.relation === "builtin" ? "part of" : "around"} ${t.parent_name}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {modes.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-mode`}>Chip type</Label>
              <NativeSelect id={`${id}-mode`} value={mode} onChange={(e) => setMode(e.target.value as "include" | "exclude")}>
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {m === "include" ? "Include" : "Leave out"}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          {onCreateTerm && query.trim().length > 1 && !exact && (
            <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-kind`}>Kind</Label>
                <NativeSelect id={`${id}-kind`} value={newKind} onChange={(e) => setNewKind(e.target.value as ScopeKind)}>
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_SINGULAR[k]}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <Button type="button" variant="outline" disabled={creating} onClick={() => void create()}>
                <Plus aria-hidden /> {creating ? "Adding…" : `Add “${query.trim()}” as a new term`}
              </Button>
              {createError && (
                <p role="alert" className="w-full text-sm text-destructive">
                  {createError}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
