import { useState } from "react";
import { message, request } from "../limits-client";
import { dashboardLanguages, resolveDashboardLanguage, type DashboardLanguage } from "../dashboard/language";
import { fieldControlClass, fieldLabelClass, fieldRowClass } from "./field-style";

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
      <label className={fieldRowClass}>
        <span className={fieldLabelClass}>Dashboard language</span>
        <select className={`${fieldControlClass} w-28`}
          value={language} disabled={pending}
          onChange={(event) => void save(resolveDashboardLanguage(event.currentTarget.value))}>
          {languageOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
