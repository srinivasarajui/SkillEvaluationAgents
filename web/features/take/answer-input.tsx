import { ArrowDown, ArrowUp } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type Answer, itemsOf, leftOf, optionsOf, rightOf, type TakeItem } from "./types";

interface Props {
  item: TakeItem;
  value: Answer;
  onChange: (a: Answer) => void;
  disabled?: boolean;
  /** id of the question prompt, used to name the answer group */
  labelledBy: string;
}

/** The answer control for one question, by type. Every type is fully keyboard operable. */
export function AnswerInput(props: Props) {
  switch (props.item.type) {
    case "mcq_single":
      return <SingleChoice {...props} />;
    case "mcq_multi":
      return <MultiChoice {...props} />;
    case "matching":
      return <Matching {...props} />;
    case "ordering":
      return <Ordering {...props} />;
    case "coding":
      return <CodeEditor {...props} />;
    default:
      return <WrittenAnswer {...props} />;
  }
}

const optionRow =
  "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors hover:bg-accent has-[[data-state=checked]]:border-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-70";

function SingleChoice({ item, value, onChange, disabled, labelledBy }: Props) {
  const id = useId();
  const options = optionsOf(item);
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={typeof value.selected === "number" ? String(value.selected) : ""}
      onValueChange={(v) => onChange({ selected: Number(v) })}
      disabled={disabled}
      className="gap-2"
    >
      {options.map((o, i) => (
        <Label key={i} htmlFor={`${id}-${i}`} className={`${optionRow} font-normal leading-normal`}>
          <RadioGroupItem id={`${id}-${i}`} value={String(i)} className="mt-0.5" />
          <Markdown text={o} inlineOnly />
        </Label>
      ))}
    </RadioGroup>
  );
}

function MultiChoice({ item, value, onChange, disabled, labelledBy }: Props) {
  const id = useId();
  const options = optionsOf(item);
  const selected = Array.isArray(value.selected) ? value.selected : [];
  return (
    <div role="group" aria-labelledby={labelledBy} aria-describedby={`${id}-hint`} className="grid gap-2">
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        Select all that apply.
      </p>
      {options.map((o, i) => (
        <Label key={i} htmlFor={`${id}-${i}`} className={`${optionRow} font-normal leading-normal`}>
          <Checkbox
            id={`${id}-${i}`}
            className="mt-0.5"
            disabled={disabled}
            checked={selected.includes(i)}
            onCheckedChange={(c) => onChange({ selected: c === true ? [...selected, i].sort((a, b) => a - b) : selected.filter((x) => x !== i) })}
          />
          <Markdown text={o} inlineOnly />
        </Label>
      ))}
    </div>
  );
}

function Matching({ item, value, onChange, disabled, labelledBy }: Props) {
  const id = useId();
  const left = leftOf(item);
  const right = rightOf(item);
  const matches = value.matches ?? left.map(() => null);
  return (
    <div role="group" aria-labelledby={labelledBy} aria-describedby={`${id}-hint`} className="grid gap-3">
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        Choose the matching answer for each item. {right.length > left.length ? "Some answers are not used." : ""}
      </p>
      {left.map((l, i) => (
        <div key={i} className="grid items-center gap-2 rounded-md border px-3 py-2.5 sm:grid-cols-[1fr_minmax(12rem,1fr)]">
          <label htmlFor={`${id}-${i}`} className="text-sm">
            <Markdown text={l} inlineOnly />
          </label>
          <NativeSelect
            id={`${id}-${i}`}
            disabled={disabled}
            value={matches[i] === null || matches[i] === undefined ? "" : String(matches[i])}
            onChange={(e) => {
              const next = [...matches];
              next[i] = e.target.value === "" ? null : Number(e.target.value);
              onChange({ matches: next });
            }}
          >
            <option value="">Choose a match</option>
            {right.map((r, j) => (
              <option key={j} value={j}>
                {r}
              </option>
            ))}
          </NativeSelect>
        </div>
      ))}
    </div>
  );
}

function Ordering({ item, value, onChange, disabled, labelledBy }: Props) {
  const id = useId();
  const items = itemsOf(item);
  const order = value.order ?? items.map((_, i) => i);
  const [announcement, setAnnouncement] = useState("");
  const listRef = useRef<HTMLOListElement>(null);

  function move(pos: number, delta: -1 | 1) {
    const to = pos + delta;
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    [next[pos], next[to]] = [next[to]!, next[pos]!];
    onChange({ order: next });
    setAnnouncement(`"${items[next[to]!]}" moved to position ${to + 1} of ${next.length}.`);
    // Keep focus on the moved item: same button if it still applies, otherwise its other button.
    requestAnimationFrame(() => {
      const row = listRef.current?.children[to];
      const atEdge = (delta === -1 && to === 0) || (delta === 1 && to === order.length - 1);
      row?.querySelector<HTMLButtonElement>(`[data-dir="${atEdge ? (delta === -1 ? "down" : "up") : delta === -1 ? "up" : "down"}"]`)?.focus();
    });
  }

  return (
    <div role="group" aria-labelledby={labelledBy} aria-describedby={`${id}-hint`} className="grid gap-2">
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        Put the items in the right order, first at the top. Use the Move up and Move down buttons.
      </p>
      <ol ref={listRef} className="grid gap-2">
        {order.map((idx, pos) => (
          <li key={idx} className="flex items-center gap-3 rounded-md border px-3 py-2">
            <span className="w-6 shrink-0 text-sm text-muted-foreground tabular-nums" aria-hidden>
              {pos + 1}.
            </span>
            <span className="flex-1 text-sm">
              <Markdown text={items[idx]} inlineOnly />
            </span>
            <span className="flex shrink-0 gap-1">
              <Button variant="outline" size="icon-sm" data-dir="up" disabled={disabled || pos === 0} onClick={() => move(pos, -1)} aria-label={`Move "${items[idx]}" up`}>
                <ArrowUp aria-hidden />
              </Button>
              <Button variant="outline" size="icon-sm" data-dir="down" disabled={disabled || pos === order.length - 1} onClick={() => move(pos, 1)} aria-label={`Move "${items[idx]}" down`}>
                <ArrowDown aria-hidden />
              </Button>
            </span>
          </li>
        ))}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/** A plain monospace editor. Tab indents; Esc then Tab moves focus on (keyboard escape from the editor). */
function CodeEditor({ item, value, onChange, disabled }: Props) {
  const id = useId();
  const escaped = useRef(false);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} id={`${id}-label`}>
        Your solution{typeof item.language === "string" && item.language ? ` (${item.language})` : ""}
      </Label>
      <Textarea
        id={id}
        aria-describedby={`${id}-hint`}
        value={value.code ?? ""}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        rows={14}
        className="min-h-64 font-mono text-sm leading-relaxed whitespace-pre"
        onChange={(e) => onChange({ code: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            escaped.current = true;
            return;
          }
          if (e.key === "Tab" && !escaped.current && !e.shiftKey) {
            e.preventDefault();
            const ta = e.currentTarget;
            ta.setRangeText("    ", ta.selectionStart, ta.selectionEnd, "end");
            onChange({ code: ta.value });
            return;
          }
          escaped.current = false;
        }}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        Tab inserts four spaces. To leave the editor with the keyboard, press Esc, then Tab.
      </p>
    </div>
  );
}

function WrittenAnswer({ value, onChange, disabled }: Props) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} id={`${id}-label`}>
        Your answer
      </Label>
      <Textarea
        id={id}
        aria-describedby={`${id}-hint`}
        value={value.text ?? ""}
        disabled={disabled}
        rows={8}
        className="min-h-48"
        onChange={(e) => onChange({ text: e.target.value })}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        Explain your reasoning. The why matters as much as the what.
      </p>
    </div>
  );
}
