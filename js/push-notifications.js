window.initPushNotificationSetup = async function ({
  buttonId = "enablePushNotificationsBtn",
  statusId = "pushNotificationStatus",
} = {}) {
  const button = document.getElementById(buttonId);
  const status = document.getElementById(statusId);
  if (!button || !status) return;

  const supported =
    "serviceWorker" in navigator &&
    "Notification" in window &&
    "PushManager" in window;
  if (!supported || !window.isSecureContext) {
    button.disabled = true;
    status.textContent =
      "Push notifications need a supported browser and a secure HTTPS connection.";
    return;
  }

  let registration;
  let isEnabled = false;
  let statusOverride = "";

  if (button.dataset.pushSetupBound === "true") return;
  button.dataset.pushSetupBound = "true";

  const renderState = () => {
    if (Notification.permission === "denied") {
      button.disabled = true;
      button.innerHTML = `Blocked in Browser <i class="fa-solid fa-ban" aria-hidden="true"></i>`;
      status.textContent =
        "Notifications are blocked for this site. Change the site permission in your browser settings to enable them.";
      return;
    }

    button.disabled = false;
    button.innerHTML = isEnabled
      ? `Disable on This Device <i class="fa-solid fa-bell-slash" aria-hidden="true"></i>`
      : `Enable on This Device <i class="fa-solid fa-bell" aria-hidden="true"></i>`;
    status.textContent = isEnabled
      ? "This device is registered to receive library alerts."
      : "Push alerts are off on this device. Enable them to receive library updates.";
    if (statusOverride) status.textContent = statusOverride;
  };

  const explainError = (error) => {
    if (error?.name === "NotAllowedError") {
      return "The browser blocked push setup. Check this site’s notification permission and try again.";
    }
    if (String(error?.code || "") === "42501") {
      return "Your account cannot save this device’s push subscription. Contact your school administrator.";
    }
    return error?.message || "Could not update push notifications. Check your connection and try again.";
  };

  try {
    registration = await navigator.serviceWorker.register("/service-worker.js");
    const subscription = await registration.pushManager.getSubscription();
    if (subscription && Notification.permission === "granted") {
      const client = window.supabaseClient;
      if (!client) throw new Error("The library service is not ready. Reload Settings and try again.");
      const authCtx = typeof window.getAuthContext === "function"
        ? await window.getAuthContext()
        : null;
      let user = authCtx?.user || null;
      if (!user) {
        const { data: userData, error: userError } = await client.auth.getUser();
        if (userError) throw userError;
        user = userData?.user || null;
      }
      if (user) {
        const { data, error } = await client
          .from("push_subscriptions")
          .select("id")
          .eq("user_id", user.id)
          .eq("endpoint", subscription.endpoint)
          .maybeSingle();
        if (error) throw error;
        isEnabled = Boolean(data);
      }
    }
  } catch (error) {
    console.error("Could not check push notification setup:", error);
    statusOverride = explainError(error);
  }
  renderState();

  button.addEventListener("click", async () => {
    statusOverride = "";
    button.disabled = true;
    button.textContent = isEnabled ? "Turning off…" : "Setting up…";
    try {
      if (isEnabled) {
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          const client = window.supabaseClient;
          if (!client) throw new Error("The library service is not ready. Reload Settings and try again.");
          const { data: userData, error: userError } = await client.auth.getUser();
          if (userError) throw userError;
          const user = userData?.user;
          if (!user) throw new Error("Sign in before changing this device’s push notifications.");
          const { error } = await client
            .from("push_subscriptions")
            .delete()
            .eq("user_id", user.id)
            .eq("endpoint", subscription.endpoint);
          if (error) throw error;
          const unsubscribed = await subscription.unsubscribe();
          if (!unsubscribed) throw new Error("The browser could not disable push alerts on this device.");
        }
        isEnabled = false;
      } else {
        let permission = Notification.permission;
        if (permission === "default") {
          permission = await Notification.requestPermission();
        }
        if (permission === "granted") {
          if (!registration) {
            registration = await navigator.serviceWorker.register("/service-worker.js");
          }
          const client = window.supabaseClient;
          if (!client) throw new Error("The library service is not ready. Reload Settings and try again.");
          const { data: userData, error: userError } = await client.auth.getUser();
          if (userError) throw userError;
          const user = userData?.user;
          if (!user) throw new Error("Sign in before enabling push notifications.");

          const vapidKey = window.T_HUB_VAPID_PUBLIC_KEY;
          if (!vapidKey) throw new Error("Push notifications are not configured for this app.");
          let subscription = await registration.pushManager.getSubscription();
          if (!subscription) {
            subscription = await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: base64UrlToUint8Array(vapidKey),
            });
          }
          const details = subscription.toJSON();
          if (!details.keys?.p256dh || !details.keys?.auth) {
            throw new Error("The browser did not return the required push subscription keys.");
          }
          const { error } = await client
            .from("push_subscriptions")
            .upsert({
              user_id: user.id,
              endpoint: subscription.endpoint,
              p256dh: details.keys?.p256dh,
              auth_key: details.keys?.auth,
            }, { onConflict: "endpoint" });
          if (error) throw error;
          isEnabled = true;
          statusOverride = "Push alerts are enabled for this device.";
        } else {
          statusOverride = permission === "denied"
            ? "Notifications are blocked in your browser. Allow them for this site, then try again."
            : "Permission was not granted. Choose Allow in the browser prompt to enable push alerts.";
        }
      }
    } catch (error) {
      console.error("Could not update push notifications:", error);
      statusOverride = explainError(error);
    } finally {
      button.disabled = false;
      renderState();
    }
  });
};

function base64UrlToUint8Array(value) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}
