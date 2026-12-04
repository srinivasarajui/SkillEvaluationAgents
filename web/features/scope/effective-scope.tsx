import { chipLabel, type EffectiveScope } from "./model";

const join = (ts: { name: string; version?: string | null }[], max = 30) => {
  const names = ts.map(chipLabel);
  return names.length > max ? `${names.slice(0, max).join(", ")} and ${names.length - max} more` : names.join(", ");
};

/** The effective scope in words: what questions may use, what they may not. Updates live while editing. */
export function EffectiveScopeView({ scope, title = "What questions may use" }: { scope: EffectiveScope; title?: string }) {
  return (
    <section aria-label={title} aria-live="polite" className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm">
      <h4 className="font-medium">{title}</h4>
      {scope.open ? (
        <p className="text-muted-foreground">No technology is named yet, so questions follow the topic name. Add chips to make the scope exact.</p>
      ) : (
        <dl className="grid gap-1.5 sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground">Included</dt>
          <dd>{join(scope.includes)}</dd>
          {scope.builtins.length > 0 && (
            <>
              <dt className="text-muted-foreground">Built in, also fine</dt>
              <dd>{join(scope.builtins)}</dd>
            </>
          )}
          {scope.implied.length > 0 && (
            <>
              <dt className="text-muted-foreground">Comes with it</dt>
              <dd>{join(scope.implied)}</dd>
            </>
          )}
        </dl>
      )}
      {(scope.excludes.length > 0 || scope.not_named.length > 0) && (
        <dl className="grid gap-1.5 sm:grid-cols-[10rem_1fr]">
          {scope.excludes.length > 0 && (
            <>
              <dt className="text-muted-foreground">Left out</dt>
              <dd>{join(scope.excludes)}</dd>
            </>
          )}
          {scope.not_named.length > 0 && (
            <>
              <dt className="text-muted-foreground">Not named, so not used</dt>
              <dd>{join(scope.not_named, 12)}</dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
