import { useCallback, useEffect, useRef, useState } from "react";
import { message, request, type RefreshPolicy } from "../limits-client";
import { fieldControlClass, fieldLabelClass, fieldRowClass } from "./field-style";

type IntervalProps = {
  field: keyof RefreshPolicy;
  label: string;
  hint: string;
  initial: number | null;
  fallback: number;
};

export function RefreshInterval({ field, label, hint, initial, fallback }: IntervalProps) {
  const id = `agent-usage-limits-${field}`;
  const [error, setError] = useState("");
  const showingFallback = useRef(false);
  const draft = useRef<{
    timer?: number;
    value?: number | null;
    queue: Promise<void>;
    revision: number;
    mounted: boolean;
  }>({ queue: Promise.resolve(), revision: 0, mounted: true });

  const flush = useCallback(() => {
    const current = draft.current;
    window.clearTimeout(current.timer);
    const value = current.value;
    if (value === undefined) return;
    current.value = undefined;
    const revision = current.revision;
    current.queue = current.queue.then(async () => {
      try {
        await request("refresh-policy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [field]: value }),
          keepalive: true,
        });
      } catch (error) {
        if (current.revision === revision) {
          current.value = value;
          if (current.mounted) setError(message(error));
        }
      }
    });
  }, [field]);

  useEffect(() => {
    const current = draft.current;
    current.mounted = true;
    return () => {
      current.mounted = false;
      flush();
    };
  }, [flush]);

  function change(input: HTMLInputElement) {
    const current = draft.current;
    window.clearTimeout(current.timer);
    current.revision++;
    current.value = undefined;
    if (!input.validity.valid) {
      setError("Enter a whole number from 0 to 4,294,967,295.");
      return;
    }
    setError("");
    current.value = input.value === "" ? null : input.valueAsNumber;
    current.timer = window.setTimeout(flush, 400);
  }

  function focus(input: HTMLInputElement) {
    if (showingFallback.current) {
      input.value = "";
      showingFallback.current = false;
    }
  }

  function blur(input: HTMLInputElement) {
    if (input.value === "" && input.validity.valid) {
      input.value = String(fallback);
      showingFallback.current = true;
    }
    flush();
  }

  return (
    <div className="space-y-1">
      <div className={fieldRowClass}>
        <div>
          <label className={fieldLabelClass} htmlFor={id}>{label}</label>
          <p id={`${id}-hint`} className="text-muted-foreground">
            {hint}
            <span className="sr-only"> Default: {fallback} seconds.</span>
          </p>
        </div>
        <input id={id} className={`${fieldControlClass} w-24 text-right placeholder:text-muted-foreground placeholder:opacity-70`}
          type="number" min={0} max={4_294_967_295} step={1}
          defaultValue={initial ?? ""} placeholder={String(fallback)}
          aria-describedby={`${id}-hint`} aria-invalid={!!error}
          onChange={(event) => change(event.currentTarget)}
          onFocus={(event) => focus(event.currentTarget)}
          onBlur={(event) => blur(event.currentTarget)}
          onKeyDown={(event) => { if (event.key === "Enter") flush(); }} />
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
