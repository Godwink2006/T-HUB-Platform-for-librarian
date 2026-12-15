function initSettingsPage() {
  document
    .getElementById("clearBrowserDataBtn")
    ?.addEventListener("click", openClearDataDialog);
  window.initPushNotificationSetup?.();
  document
    .getElementById("cancelClearDataBtn")
    ?.addEventListener("click", closeClearDataDialog);
  document
    .getElementById("confirmClearDataBtn")
    ?.addEventListener("click", clearCurrentBrowserData);
  document.getElementById("clearDataDialog")?.addEventListener("click", (event) => {
    if (event.target.id === "clearDataDialog") closeClearDataDialog();
  });
  document.addEventListener("keydown", handleClearDataDialogKeydown);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initSettingsPage);
} else {
  initSettingsPage();
}

let clearDataDialogTrigger = null;

function openClearDataDialog(event) {
  const dialog = document.getElementById("clearDataDialog");
  if (!dialog) return;

  clearDataDialogTrigger = event.currentTarget;
  dialog.hidden = false;
  dialog.setAttribute("aria-hidden", "false");
  document.body.classList.add("settings-modal-open");
  requestAnimationFrame(() => {
    document.getElementById("cancelClearDataBtn")?.focus();
  });
}

function closeClearDataDialog() {
  const dialog = document.getElementById("clearDataDialog");
  if (!dialog || dialog.dataset.busy === "true") return;

  dialog.hidden = true;
  dialog.setAttribute("aria-hidden", "true");
  document.body.classList.remove("settings-modal-open");
  clearDataDialogTrigger?.focus();
}

function handleClearDataDialogKeydown(event) {
  const dialog = document.getElementById("clearDataDialog");
  if (!dialog || dialog.hidden) return;

  if (event.key === "Escape") {
    event.preventDefault();
    closeClearDataDialog();
    return;
  }

  if (event.key === "Tab") {
    const buttons = [
      document.getElementById("cancelClearDataBtn"),
      document.getElementById("confirmClearDataBtn"),
    ].filter((button) => button && !button.disabled);
    if (buttons.length === 0) return;

    const firstButton = buttons[0];
    const lastButton = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === firstButton) {
      event.preventDefault();
      lastButton.focus();
    } else if (!event.shiftKey && document.activeElement === lastButton) {
      event.preventDefault();
      firstButton.focus();
    }
  }
}

async function clearCurrentBrowserData() {
  const dialog = document.getElementById("clearDataDialog");
  const confirmButton = document.getElementById("confirmClearDataBtn");
  const cancelButton = document.getElementById("cancelClearDataBtn");
  if (!dialog || !confirmButton || dialog.dataset.busy === "true") return;

  dialog.dataset.busy = "true";
  confirmButton.disabled = true;
  confirmButton.textContent = "Logging out and clearing data…";
  if (cancelButton) cancelButton.disabled = true;

  try {
    if (window.thubDB) {
      await window.thubDB.clearAll();
    }
    window.libraryPageCache?.clearAll();
  } catch (error) {
    console.warn("Could not clear library page cache:", error);
  }

  try {
    if (window.supabaseClient?.auth) {
      const { error } = await window.supabaseClient.auth.signOut({
        scope: "local",
      });
      if (error) console.warn("Local Supabase sign-out returned an error:", error);
    }
  } catch (error) {
    console.warn("Supabase sign-out failed; clearing this site's local session anyway:", error);
  }

  try {
    window.localStorage.clear();
  } catch (error) {
    console.warn("Could not clear local storage:", error);
  }

  try {
    window.sessionStorage.clear();
  } catch (error) {
    console.warn("Could not clear session storage:", error);
  }

  try {
    const cacheNames = await window.caches?.keys();
    await Promise.all((cacheNames || []).map((name) => window.caches.delete(name)));
  } catch (error) {
    console.warn("Could not clear this site's cached files:", error);
  }

  try {
    const registrations = await navigator.serviceWorker?.getRegistrations();
    await Promise.all((registrations || []).map((registration) => registration.unregister()));
  } catch (error) {
    console.warn("Could not unregister this site's service workers:", error);
  }

  try {
    if (typeof window.indexedDB?.databases === "function") {
      const databases = await window.indexedDB.databases();
      await Promise.all(
        databases
          .filter((database) => database.name)
          .map(
            (database) =>
              new Promise((resolve) => {
                const request = window.indexedDB.deleteDatabase(database.name);
                request.onsuccess = resolve;
                request.onerror = resolve;
                request.onblocked = resolve;
              }),
          ),
      );
    }
  } catch (error) {
    console.warn("Could not clear this site's IndexedDB data:", error);
  }

  try {
    document.cookie.split(";").forEach((cookie) => {
      const cookieName = cookie.split("=")[0].trim();
      if (cookieName) {
        document.cookie = `${cookieName}=; Max-Age=0; path=/; SameSite=Lax`;
      }
    });
  } catch (error) {
    console.warn("Could not clear this site's accessible cookies:", error);
  }

  window.location.replace("/index.html");
}
