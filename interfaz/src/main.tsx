import "./polyfills";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { ShapeProvider } from "./lib/shape-context.tsx";
import { CURRENT_APP_VERSION } from "./hooks/useAppVersion";

// Desinstalar cualquier Service Worker heredado de la PWA vieja y limpiar CacheStorage
if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.getRegistrations().then(async (registrations) => {
    if (registrations.length === 0) return;
    await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));
    if ("caches" in window) {
      const keys = await caches.keys().catch(() => [] as string[]);
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
    if (!sessionStorage.getItem("miplus_sw_cleaned")) {
      sessionStorage.setItem("miplus_sw_cleaned", "1");
      window.location.reload();
    }
  }).catch(() => {});
}

// Auto-recuperación única ante chunks obsoletos tras un deploy
if (typeof window !== "undefined") {
  const CHUNK_RELOAD_KEY = "miplus_chunk_reloaded_at";
  const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

  window.addEventListener("vite:preloadError", (event) => {
    try {
      const lastReloadRaw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
      const lastReload = lastReloadRaw ? Number(lastReloadRaw) : 0;
      const now = Date.now();
      if (!lastReload || Number.isNaN(lastReload) || now - lastReload > CHUNK_RELOAD_COOLDOWN_MS) {
        event.preventDefault();
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        const u = new URL(window.location.href);
        u.searchParams.set("reload", String(now));
        window.location.replace(u.toString());
      }
    } catch {
      // Evitar bucle si sessionStorage no está disponible
    }
  });
}

// Auto-purga de CacheStorage ante cambios de versión (preserva 100% localStorage e IndexedDB)
const LAST_BOOT_VERSION_KEY = "miplus_last_boot_version";
const lastVersion = localStorage.getItem(LAST_BOOT_VERSION_KEY);
if (lastVersion !== CURRENT_APP_VERSION) {
  if (typeof window !== "undefined" && "caches" in window) {
    caches.keys().then((keys) => {
      keys.forEach((key) => caches.delete(key));
    });
  }
  localStorage.setItem(LAST_BOOT_VERSION_KEY, CURRENT_APP_VERSION);
}

// Restaurar tema oscuro guardado
const savedTheme = localStorage.getItem("theme");
if (savedTheme === "dark") {
  document.documentElement.classList.add("dark");
}

// Restaurar tinte de color guardado
const savedTint = localStorage.getItem("app-tint");
if (savedTint && savedTint !== "neutral") {
  document.documentElement.setAttribute("data-tint", savedTint);
}

// Clase base únicamente para Desktop
if (typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)) {
  document.documentElement.classList.add("is-tauri");
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
root.render(
  <React.StrictMode>
    <ShapeProvider defaultShape="rounded">
      <App />
    </ShapeProvider>
  </React.StrictMode>
);
