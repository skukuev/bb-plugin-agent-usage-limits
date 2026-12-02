import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { bb } from "./package.json";

function Dashboard() {
  return (
    <iframe
      src="/api/v1/plugins/provider-limits/http/dashboard"
      title="Лимиты провайдеров"
      style={{ display: "block", width: "100%", height: "100%", border: 0 }}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "dashboard",
    title: "Лимиты провайдеров",
    icon: bb.branding.icon,
    path: "dashboard",
    component: Dashboard,
  });
});
