import { useEffect, useState } from "react";

const colors = new Map([
  ["red", "#e5484d"],
  ["orange", "#f76b15"],
  ["yellow", "#ffba18"],
  ["green", "#30a46c"],
  ["teal", "#12a594"],
  ["blue", "#0090ff"],
  ["purple", "#8e4ec6"],
  ["pink", "#d6409f"],
]);

export function useFaviconColor() {
  const [color, setColor] = useState<string>();

  useEffect(() => {
    // BB updates the app manifest in the same tab, including in standalone mode.
    const manifest = document.getElementById("app-manifest");
    if (!manifest) return;

    function readColor() {
      const match = manifest?.getAttribute("href")?.match(/\/manifest-([a-z]+)\.webmanifest$/);
      setColor(match ? colors.get(match[1]) : undefined);
    }

    const observer = new window.MutationObserver(readColor);
    observer.observe(manifest, { attributeFilter: ["href"] });
    readColor();
    return () => observer.disconnect();
  }, []);

  return color;
}
