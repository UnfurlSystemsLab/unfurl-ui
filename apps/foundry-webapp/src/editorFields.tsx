/**
 * The editor's fields (LLD-foundry-configurator-and-console 10.4 and 10.5). Each field edits one value of the draft and is
 * identified by the JSON Pointer it edits (`data-pointer`), the same pointer Foundry's issues name; the issues that land on it
 * (see `issueTarget`) are shown under it as text. The fields hold no rules: what is wrong is Foundry's answer alone.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { FoundryDraftIssue } from "@unfurl/foundry-client";

/** The issues placed on fields, by the pointer of the field each lands on (`""`: the draft as a whole). */
export const PlacedIssues = createContext<ReadonlyMap<string, readonly FoundryDraftIssue[]>>(new Map());

/** The issues that landed on one field, as text under it. */
export function FieldIssues({ path }: { readonly path: string }) {
  const issues = useContext(PlacedIssues).get(path) ?? [];
  if (issues.length === 0) return null;
  return (
    <ul className="foundry-issues" role="alert" aria-label={`Issues at ${path}`}>
      {issues.map(issue => <li key={`${issue.code}:${issue.path}`} className="foundry-issue" data-issue-path={issue.path}>{issue.message} ({issue.code})</li>)}
    </ul>
  );
}

/** Composite: a labelled field, its control and its issues, identified by the pointer it edits. */
function Field({ label, path, children, hint }: { readonly label: string; readonly path: string; readonly children: ReactNode; readonly hint?: string }) {
  const marked = (useContext(PlacedIssues).get(path) ?? []).length > 0;
  return (
    <div className={marked ? "foundry-field foundry-field-issue" : "foundry-field"} data-pointer={path}>
      <label>
        <span className="foundry-field-label">{label}</span>
        {children}
      </label>
      {hint && <p className="foundry-hint">{hint}</p>}
      <FieldIssues path={path} />
    </div>
  );
}

/** A text field; `onChange` receives the text as typed. */
export function TextField({ label, path, value, onChange, hint, placeholder }: {
  readonly label: string; readonly path: string; readonly value: string; readonly onChange: (text: string) => void;
  readonly hint?: string; readonly placeholder?: string;
}) {
  return (
    <Field label={label} path={path} {...(hint ? { hint } : {})}>
      <input value={value} onChange={event => onChange(event.target.value)} {...(placeholder ? { placeholder } : {})} />
    </Field>
  );
}

/** A multi-line text field (a prompt's Markdown). */
export function TextAreaField({ label, path, value, onChange, rows = 6 }: {
  readonly label: string; readonly path: string; readonly value: string; readonly onChange: (text: string) => void; readonly rows?: number;
}) {
  return (
    <Field label={label} path={path}>
      <textarea rows={rows} value={value} onChange={event => onChange(event.target.value)} />
    </Field>
  );
}

/** One choice of a select: its value and what is shown. */
export type Choice = { readonly value: string; readonly label: string };

/**
 * A choice from the server's list. A current value the list does not hold is still shown (marked "not listed"), so a
 * draft is never changed by opening it; `none`, when given, is the label of the unset choice.
 */
export function SelectField({ label, path, value, choices, onChange, none, hint }: {
  readonly label: string; readonly path: string; readonly value: string; readonly choices: readonly Choice[];
  readonly onChange: (value: string) => void; readonly none?: string; readonly hint?: string;
}) {
  const listed = value === "" || choices.some(choice => choice.value === value);
  return (
    <Field label={label} path={path} {...(hint ? { hint } : {})}>
      <select value={value} onChange={event => onChange(event.target.value)}>
        {none !== undefined && <option value="">{none}</option>}
        {!listed && <option value={value}>{value} (not listed)</option>}
        {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </Field>
  );
}

/** A set of choices, each a checkbox; the order of `selected` is the draft's, and new choices are appended. */
export function CheckboxGroupField({ label, path, selected, choices, onToggle, empty }: {
  readonly label: string; readonly path: string; readonly selected: readonly string[]; readonly choices: readonly Choice[];
  readonly onToggle: (value: string, checked: boolean) => void; readonly empty: string;
}) {
  const unlisted = selected.filter(value => !choices.some(choice => choice.value === value));
  const all = [...choices, ...unlisted.map(value => ({ value, label: `${value} (not listed)` }))];
  return (
    <div className={(useContext(PlacedIssues).get(path) ?? []).length > 0 ? "foundry-field foundry-field-issue" : "foundry-field"} data-pointer={path}>
      <fieldset>
        <legend>{label}</legend>
        {all.length === 0 ? <p className="foundry-hint">{empty}</p> : all.map(choice => (
          <label key={choice.value} className="foundry-check">
            <input type="checkbox" checked={selected.includes(choice.value)} onChange={event => onToggle(choice.value, event.target.checked)} />
            {choice.label}
          </label>
        ))}
      </fieldset>
      <FieldIssues path={path} />
    </div>
  );
}

/**
 * A JSON value edited as text. The text is the author's until it parses: text that does not parse is refused in place with
 * the parser's words, and the draft keeps its last value. A value changed elsewhere (another panel, a restore) replaces
 * the text.
 */
export function JsonField({ label, path, value, onChange, rows = 4, hint }: {
  readonly label: string; readonly path: string; readonly value: unknown; readonly onChange: (value: unknown) => void;
  readonly rows?: number; readonly hint?: string;
}) {
  const shown = JSON.stringify(value ?? null, null, 2);
  const [text, setText] = useState(shown);
  const [problem, setProblem] = useState<string>();
  useEffect(() => { setText(shown); setProblem(undefined); }, [shown]);
  const apply = () => {
    try {
      const parsed: unknown = JSON.parse(text);
      setProblem(undefined);
      if (JSON.stringify(parsed, null, 2) !== shown) onChange(parsed);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <Field label={label} path={path} {...(hint ? { hint } : {})}>
      <textarea rows={rows} value={text} spellCheck={false} onChange={event => setText(event.target.value)} onBlur={apply} />
      {problem && <span className="foundry-error" role="alert">Not JSON, so the draft is unchanged: {problem}</span>}
    </Field>
  );
}
