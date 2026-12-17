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

function averageIconColor(image: HTMLImageElement) {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return;

  context.drawImage(image, 0, 0, size, size);
  const { data } = context.getImageData(0, 0, size, size);
  let red = 0;
  let green = 0;
  let blue = 0;
  let weight = 0;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    red += data[index] * alpha;
    green += data[index + 1] * alpha;
    blue += data[index + 2] * alpha;
    weight += alpha;
  }
  if (weight) return `rgb(${Math.round(red / weight)}, ${Math.round(green / weight)}, ${Math.round(blue / weight)})`;
}

export function useFaviconColor() {
  const [color, setColor] = useState<string>();

  useEffect(() => {
    // BB updates the app manifest in the same tab, including in standalone mode.
    const manifest = document.getElementById("app-manifest");
    if (!manifest) return;

    const root = document.documentElement;
    let dark = root.classList.contains("dark");
    let image: HTMLImageElement | undefined;

    function readColor() {
      if (image) image.onload = null;
      const match = manifest?.getAttribute("href")?.match(/\/manifest-([a-z]+)\.webmanifest$/);
      const selectedColor = match && colors.get(match[1]);
      setColor(selectedColor || undefined);
      if (selectedColor) return;

      // Sample BB's base icon before it adds the unread notification badge.
      const icon = new window.Image();
      icon.onload = () => setColor(averageIconColor(icon));
      icon.src = dark ? "/favicon-32x32-dark.png" : "/favicon-32x32.png";
      image = icon;
    }

    const observer = new window.MutationObserver(readColor);
    observer.observe(manifest, { attributeFilter: ["href"] });
    const themeObserver = new window.MutationObserver(() => {
      const currentDark = root.classList.contains("dark");
      if (dark === currentDark) return;
      dark = currentDark;
      readColor();
    });
    themeObserver.observe(root, { attributeFilter: ["class"] });
    readColor();
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
      if (image) image.onload = null;
    };
  }, []);

  return color;
}
