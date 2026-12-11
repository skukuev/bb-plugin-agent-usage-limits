import { definePluginApp, experimental_useProviders, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { ProviderSettings } from "./settings/provider-settings";
import { Dashboard } from "./dashboard/dashboard";
import { bb } from "../package.json";

function DashboardPanel() {
  const navigate = useBbNavigate();
  const { providers } = experimental_useProviders();
  return <Dashboard directory={providers} openSettings={() => navigate.experimental_toSettings()} />;
}

function SettingsPanel() {
  const { providers } = experimental_useProviders();
  return <ProviderSettings directory={providers} />;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "dashboard",
    title: "Лимиты провайдеров",
    icon: bb.branding.icon,
    path: "dashboard",
    component: DashboardPanel,
  });
  app.slots.settingsSection({
    id: "visibility",
    title: "Провайдеры на дашборде",
    component: SettingsPanel,
  });
});
