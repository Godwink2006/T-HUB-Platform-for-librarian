function escapeDashboardText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function announcementTargetsRole(targetAudience, role) {
  const targets = String(targetAudience || "")
    .split(",")
    .map((audience) => audience.trim().toLowerCase().replace(/s$/, ""));
  return targets.includes("all") || targets.includes(String(role || "").toLowerCase());
}

function renderDashboardAnnouncements(container, announcements, role) {
  const visibleAnnouncements = (announcements || []).filter((announcement) =>
    announcementTargetsRole(announcement.target_audience, role),
  );

  if (!visibleAnnouncements.length) {
    container.innerHTML = `
      <div class="announcement-item empty-state dashboard-announcement-empty">
        <i class="fa-solid fa-bullhorn" aria-hidden="true"></i>
        <h4>No announcements</h4>
        <p>Library announcements for your account will appear here.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = visibleAnnouncements.map((announcement) => {
    const status = String(announcement.status || "Normal");
    const statusClass = status.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const date = announcement.created_at
      ? new Date(announcement.created_at).toLocaleDateString()
      : "";
    return `
      <article class="announcement-item dashboard-announcement">
        <div class="dashboard-announcement-heading">
          <h4>${escapeDashboardText(announcement.title || "Announcement")}</h4>
          <span class="announcement-status announcement-status-${escapeDashboardText(statusClass)}">${escapeDashboardText(status)}</span>
        </div>
        <p>${escapeDashboardText(announcement.message || "")}</p>
        ${date ? `<time datetime="${escapeDashboardText(announcement.created_at)}">${escapeDashboardText(date)}</time>` : ""}
      </article>
    `;
  }).join("");
}

const DASHBOARD_CACHE_PAGE = "dashboard";

function renderDashboardData(data) {
  if (!data) return;

  if (data.librarian) {
    const image = document.getElementById("dashboardLibrarianAvatar");
    if (image) {
      if (data.librarian.photoUrl) image.src = data.librarian.photoUrl;
      if (data.librarian.alt) image.alt = data.librarian.alt;
    }
  }

  if (data.userCount !== undefined) {
    const count = document.getElementById("libraryUsersCount");
    const subtext = document.getElementById("libraryUsersSubtext");
    if (count) count.textContent = data.userCount;
    if (subtext) subtext.textContent = data.userSubtext || "Profiles linked to this school";
  }

  if (data.metrics) {
    Object.entries(data.metrics).forEach(([metricId, val]) => {
      const countEl = document.getElementById(`${metricId}Count`);
      const subtextEl = document.getElementById(`${metricId}Subtext`);
      if (countEl && val.count !== undefined) countEl.textContent = val.count;
      if (subtextEl && val.detail) subtextEl.textContent = val.detail;
    });
  }

  if (data.announcements) {
    const announcementContainer = document.getElementById("announcementPreviewContainer");
    if (announcementContainer) {
      renderDashboardAnnouncements(announcementContainer, data.announcements, data.role || "librarian");
    }
  }
}

async function restoreCachedDashboard() {
  try {
    await window.thubDBReady;
    const cached = window.libraryPageCache?.readLast(DASHBOARD_CACHE_PAGE) ||
      await window.libraryPageCache?.readLastAsync(DASHBOARD_CACHE_PAGE);
    if (cached?.data) {
      renderDashboardData(cached.data);
      return true;
    }
  } catch (error) {
    console.warn("Could not restore cached dashboard:", error);
  }
  return false;
}

async function refreshDashboardSnapshot(authContext) {
  if (!authContext?.user?.id || !authContext?.profile?.school_id) return;
  window.clearSupabaseReadCache?.();

  const [userCountResult, metricsResult, announcementsResult, librarianResult] =
    await Promise.allSettled([
      loadLibraryUserCount(authContext.profile.school_id),
      loadLibraryMetrics(authContext.profile.school_id),
      loadLibraryAnnouncements(authContext.profile.school_id, authContext.profile.role),
      loadDashboardLibrarianPhoto(authContext.user.id, authContext.profile),
    ]);

  const cached = window.libraryPageCache?.readLast(DASHBOARD_CACHE_PAGE)?.data || {};
  const snapshot = {
    ...cached,
    role: authContext.profile.role || "librarian",
    schoolId: authContext.profile.school_id,
  };

  if (userCountResult.status === "fulfilled" && userCountResult.value) {
    snapshot.userCount = userCountResult.value.userCount;
    snapshot.userSubtext = userCountResult.value.userSubtext;
  } else {
    console.warn("Realtime dashboard refresh could not update the user count:", userCountResult.reason);
  }
  if (metricsResult.status === "fulfilled" && metricsResult.value) {
    snapshot.metrics = metricsResult.value;
  }
  if (announcementsResult.status === "fulfilled") {
    snapshot.announcements = announcementsResult.value || [];
  } else {
    console.warn("Realtime dashboard refresh could not update announcements:", announcementsResult.reason);
  }
  if (librarianResult.status === "fulfilled" && librarianResult.value) {
    snapshot.librarian = librarianResult.value;
  }

  renderDashboardData(snapshot);
  window.libraryPageCache?.write(DASHBOARD_CACHE_PAGE, authContext.user.id, snapshot);
}

function subscribeToDashboardChanges(authContext) {
  const client = window.supabaseClient;
  const schoolId = authContext?.profile?.school_id;
  if (!client || !schoolId) return;

  let refreshTimer = null;
  let refreshInProgress = false;
  let refreshQueued = false;
  let active = true;
  let connectionFailureShown = false;

  const refresh = async () => {
    if (!active) return;
    if (refreshInProgress) {
      refreshQueued = true;
      return;
    }
    refreshInProgress = true;
    try {
      await refreshDashboardSnapshot(authContext);
    } catch (error) {
      console.warn("Could not refresh the dashboard after a realtime update:", error);
    } finally {
      refreshInProgress = false;
      if (refreshQueued && active) {
        refreshQueued = false;
        refresh();
      }
    }
  };

  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 300);
  };

  const channel = client
    .channel(`librarian-dashboard:${schoolId}:${authContext.user.id}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "profiles",
      filter: `school_id=eq.${schoolId}`,
    }, scheduleRefresh)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "books",
      filter: `school_id=eq.${schoolId}`,
    }, scheduleRefresh)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "book_borrowings",
      filter: `school_id=eq.${schoolId}`,
    }, scheduleRefresh)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "announcements",
      filter: `school_id=eq.${schoolId}`,
    }, scheduleRefresh)
    .subscribe((status, error) => {
      if ((status === "CHANNEL_ERROR" || status === "TIMED_OUT") && !connectionFailureShown) {
        connectionFailureShown = true;
        console.warn("Dashboard realtime subscription is unavailable:", error || status);
        window.showToast?.(
          "Dashboard live updates are disconnected. Enable profiles, books, book_borrowings, and announcements in the Supabase Realtime publication.",
          "error",
          9000,
        );
      }
    });

  document.addEventListener("spa:before-navigate", () => {
    active = false;
    clearTimeout(refreshTimer);
    client.removeChannel(channel);
  }, { once: true });
}

async function loadLibraryUserCount(schoolId) {
  const count = document.getElementById("libraryUsersCount");
  const subtext = document.getElementById("libraryUsersSubtext");
  if (!count || !subtext) return null;

  const { count: totalUsers, error } = await window.supabaseClient
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId);

  if (error) throw error;
  const formattedCount = new Intl.NumberFormat().format(totalUsers ?? 0);
  count.textContent = formattedCount;
  subtext.textContent = "Profiles linked to this school";
  return { userCount: formattedCount, userSubtext: "Profiles linked to this school" };
}

async function loadLibraryMetrics(schoolId) {
  const metrics = [
    {
      id: "dashboardBookTitles",
      query: () => window.supabaseClient
        .from("books")
        .select("id", { count: "exact", head: true })
        .eq("school_id", schoolId),
      detail: "Titles in the school catalog",
    },
    {
      id: "dashboardBorrowed",
      query: () => window.supabaseClient
        .from("book_borrowings")
        .select("id", { count: "exact", head: true })
        .eq("school_id", schoolId)
        .in("status", ["borrowed", "overdue"]),
      detail: "Books currently out",
    },
    {
      id: "dashboardReturned",
      query: () => window.supabaseClient
        .from("book_borrowings")
        .select("id", { count: "exact", head: true })
        .eq("school_id", schoolId)
        .eq("status", "returned"),
      detail: "Completed returns on record",
    },
  ];

  const results = {};
  await Promise.all(metrics.map(async (metric) => {
    const countElement = document.getElementById(`${metric.id}Count`);
    const subtextElement = document.getElementById(`${metric.id}Subtext`);
    if (!countElement || !subtextElement) return;

    try {
      const { count, error } = await metric.query();
      if (error) throw error;
      const formatted = new Intl.NumberFormat().format(count ?? 0);
      countElement.textContent = formatted;
      subtextElement.textContent = metric.detail;
      results[metric.id] = { count: formatted, detail: metric.detail };
    } catch (error) {
      console.error(`Could not load ${metric.id} dashboard count:`, error);
      countElement.textContent = "—";
      subtextElement.textContent = "Count is unavailable.";
      results[metric.id] = { count: "—", detail: "Count is unavailable." };
    }
  }));
  return results;
}

async function loadLibraryAnnouncements(schoolId, role) {
  const container = document.getElementById("announcementPreviewContainer");
  if (!container) return [];

  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await window.supabaseClient
    .from("announcements")
    .select("title, message, status, target_audience, created_at")
    .eq("school_id", schoolId)
    .or(`expiry_date.is.null,expiry_date.gte.${today}`)
    .order("created_at", { ascending: false });

  if (error) throw error;
  renderDashboardAnnouncements(container, data, role);
  return data || [];
}

async function loadDashboardLibrarianPhoto(userId, profile = null) {
  const image = document.getElementById("dashboardLibrarianAvatar");
  if (!image || !userId) return null;

  let data = profile;
  if (!data || data.photo_url === undefined) {
    const { data: fetchedProfile, error } = await window.supabaseClient
      .from("profiles")
      .select("full_name, photo_url")
      .eq("id", userId)
      .maybeSingle();

    if (error) throw error;
    data = fetchedProfile;
  }
  const alt = `${data?.full_name || "Librarian"} profile photo`;
  image.alt = alt;

  const photoUrl = data?.photo_url;
  if (!photoUrl) return { photoUrl: "", alt };
  try {
    const parsedPhotoUrl = new URL(photoUrl, window.location.href);
    if (["https:", "http:"].includes(parsedPhotoUrl.protocol)) {
      image.src = parsedPhotoUrl.href;
      return { photoUrl: parsedPhotoUrl.href, alt };
    }
  } catch (error) {
    console.warn("Ignoring invalid librarian photo URL:", error);
  }
  return { photoUrl: "", alt };
}

document.addEventListener("DOMContentLoaded", async () => {
  // Paint saved data immediately, then keep it current through realtime events.
  const hasCachedDashboard = await restoreCachedDashboard();

  const announcementContainer = document.getElementById("announcementPreviewContainer");
  const count = document.getElementById("libraryUsersCount");
  const subtext = document.getElementById("libraryUsersSubtext");

  try {
    const authContext = await Promise.race([
      window.getAuthContext(),
      new Promise((resolve) => setTimeout(() => resolve(null), 10000)),
    ]);
    const schoolId = authContext?.profile?.school_id;
    if (!schoolId) throw new Error("Your account is not linked to a school.");

    subscribeToDashboardChanges(authContext);
    if (hasCachedDashboard) return;

    const librarianPromise = loadDashboardLibrarianPhoto(authContext.user?.id, authContext.profile).catch((error) => {
      console.error("Could not load the librarian profile photo:", error);
      return null;
    });

    const dashboardLoads = Promise.allSettled([
        loadLibraryUserCount(schoolId),
        loadLibraryMetrics(schoolId),
        loadLibraryAnnouncements(schoolId, authContext.profile.role),
        librarianPromise,
      ]);
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 12000));
    const loadResults = await Promise.race([dashboardLoads, timeout]);

    if (!loadResults) {
      if (count) count.textContent = "—";
      if (subtext) subtext.textContent = "Data unavailable. Use Refresh to try again.";
      ["dashboardBookTitles", "dashboardBorrowed", "dashboardReturned"].forEach((id) => {
        const value = document.getElementById(`${id}Count`);
        const detail = document.getElementById(`${id}Subtext`);
        if (value) value.textContent = "—";
        if (detail) detail.textContent = "Data unavailable. Use Refresh to try again.";
      });
      if (announcementContainer) {
        renderDashboardAnnouncements(announcementContainer, [], authContext.profile.role);
      }
      const unavailableSnapshot = {
        role: authContext.profile?.role || "librarian",
        schoolId,
        userCount: "—",
        userSubtext: "Data unavailable. Use Refresh to try again.",
        metrics: Object.fromEntries(["dashboardBookTitles", "dashboardBorrowed", "dashboardReturned"]
          .map((id) => [id, { count: "—", detail: "Data unavailable. Use Refresh to try again." }])),
        announcements: [],
      };
      if (authContext.user?.id) window.libraryPageCache?.write(DASHBOARD_CACHE_PAGE, authContext.user.id, unavailableSnapshot);
      return;
    }

    const [userCountResult, metricsResult, announcementsResult, librarianResult] = loadResults;

    const dashboardSnapshot = {
      role: authContext.profile?.role || "librarian",
      schoolId,
    };

    if (userCountResult.status === "fulfilled" && userCountResult.value) {
      dashboardSnapshot.userCount = userCountResult.value.userCount;
      dashboardSnapshot.userSubtext = userCountResult.value.userSubtext;
    } else if (userCountResult.status === "rejected") {
      console.error("Could not count school profiles:", userCountResult.reason);
      if (count && count.textContent === "—") count.textContent = "—";
      if (subtext) subtext.textContent = "Use Refresh to try loading the count again.";
      dashboardSnapshot.userCount = "—";
      dashboardSnapshot.userSubtext = "Use Refresh to try loading the count again.";
    }

    if (metricsResult.status === "fulfilled" && metricsResult.value) {
      dashboardSnapshot.metrics = metricsResult.value;
    }

    if (announcementsResult.status === "fulfilled" && announcementsResult.value) {
      dashboardSnapshot.announcements = announcementsResult.value;
    } else if (announcementsResult.status === "rejected" && announcementContainer) {
      console.error("Could not load library announcements:", announcementsResult.reason);
      dashboardSnapshot.announcements = [];
      if (!announcementContainer.querySelector(".announcement-item.dashboard-announcement")) {
        announcementContainer.innerHTML = `
          <div class="announcement-item empty-state">
            <h4>Announcements are unavailable</h4>
            <p>Please try again later.</p>
          </div>
        `;
      }
    }

    if (librarianResult.status === "fulfilled" && librarianResult.value) {
      dashboardSnapshot.librarian = librarianResult.value;
    }

    if (authContext.user?.id) {
      window.libraryPageCache?.write(DASHBOARD_CACHE_PAGE, authContext.user.id, dashboardSnapshot);
    }
  } catch (error) {
    console.error("Could not load the library dashboard:", error);
    if (count && count.textContent === "—") count.textContent = "—";
    if (subtext) subtext.textContent = "Use Refresh to try loading the count again.";
    ["dashboardBookTitles", "dashboardBorrowed", "dashboardReturned"].forEach((id) => {
      const value = document.getElementById(`${id}Count`);
      const detail = document.getElementById(`${id}Subtext`);
      if (value) value.textContent = "—";
      if (detail) detail.textContent = "Use Refresh to try loading data again.";
    });
    if (announcementContainer && !announcementContainer.querySelector(".announcement-item.dashboard-announcement")) {
      announcementContainer.innerHTML = `
        <div class="announcement-item empty-state">
          <h4>Could not load announcements</h4>
          <p>Use Refresh to try again.</p>
        </div>
      `;
    }
  }
});
