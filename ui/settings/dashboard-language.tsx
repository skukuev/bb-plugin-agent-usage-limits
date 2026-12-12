import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useState } from "react";
import { message, request } from "../limits-client";
import { dashboardLanguages, resolveDashboardLanguage, type DashboardLanguage } from "../dashboard/language";
import { fieldLabelClass, fieldRowClass } from "./field-style";

const languageOptions = Object.entries(dashboardLanguages)
  .sort(([, first], [, second]) => first.localeCompare(second, "en"));

export function DashboardLanguageSetting({ initial }: { initial: DashboardLanguage }) {
  const [language, setLanguage] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function save(next: DashboardLanguage) {
    setPending(true);
    setError("");
    try {
      const result = await request<{ dashboardLanguage: DashboardLanguage }>("dashboard-language", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dashboardLanguage: next }),
      });
      setLanguage(result.dashboardLanguage);
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-1">
      <div className={fieldRowClass}>
        <span id="dashboard-language-label" className={fieldLabelClass}>Dashboard language</span>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-labelledby="dashboard-language-label"
            disabled={pending}
            className="inline-flex h-9 min-w-28 shrink-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            {dashboardLanguages[language]}
            <span aria-hidden="true" className="mb-1 size-2 rotate-45 border-r border-b border-muted-foreground" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              collisionPadding={8}
              className="z-50 min-w-36 rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
            >
              <DropdownMenu.RadioGroup value={language}
                onValueChange={(value) => void save(resolveDashboardLanguage(value))}>
                {languageOptions.map(([id, name]) => (
                  <DropdownMenu.RadioItem key={id} value={id}
                    className="flex cursor-default items-center justify-between gap-3 rounded-sm px-2 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                    {name}
                    <DropdownMenu.ItemIndicator aria-hidden="true">✓</DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
