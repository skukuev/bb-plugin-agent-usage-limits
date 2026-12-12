import { useState } from "react";
import { message, request, type DashboardLanguage } from "../limits-client";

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
      <label className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Dashboard language</span>
        <select className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
          value={language} disabled={pending}
          onChange={(event) => void save(event.currentTarget.value === "en" ? "en" : "ru")}>
          <option value="ru">Russian</option>
          <option value="en">English</option>
        </select>
      </label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
