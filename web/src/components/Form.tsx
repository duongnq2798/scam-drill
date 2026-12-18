import type { ReactNode } from "react";

/** Form pieces shared by the sign-up form and the judge box: labels, hints and errors tied to their fields. */

export const describedBy = (...ids: (string | false | undefined)[]): string | undefined => {
  const list = ids.filter((x): x is string => typeof x === "string" && x.length > 0);
  return list.length ? list.join(" ") : undefined;
};

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error">
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" className="field-error__icon">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 4.5 V8.8 M8 11.2 V11.3" />
      </svg>
      {message}
    </p>
  );
}

export function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="hint">
      {children}
    </p>
  );
}

/**
 * The error summary: one live region (role=alert) above the form. It lists each wrong field as a link that moves focus to it,
 * or shows one message for a refusal that belongs to no field.
 */
export function ErrorSummary<K extends string>({ errors, order, labels, message, idFor }: {
  errors: Partial<Record<K, string>>;
  order: readonly K[];
  labels: Record<K, string>;
  message?: string | null;
  idFor: (k: K) => string;
}) {
  const wrong = order.filter((k) => errors[k]);
  if (wrong.length === 0 && !message) return null;
  return (
    <div role="alert" className="error-summary">
      {wrong.length > 0 ? (
        <>
          <p className="error-summary__title">Please fix {wrong.length} {wrong.length === 1 ? "field" : "fields"}:</p>
          <ul className="error-summary__list">
            {wrong.map((k) => (
              <li key={k}>
                <a
                  href={`#${idFor(k)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(idFor(k))?.focus();
                  }}
                >
                  {labels[k]}: {errors[k]}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="error-summary__title">{message}</p>
      )}
    </div>
  );
}
