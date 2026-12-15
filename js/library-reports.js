/**
 * library-reports.js
 * Generates aggregated library inventory counts, borrowings, returns,
 * overdue items, and detailed book status tracking.
 */

const LIBRARY_REPORTS_CACHE_PAGE = "library-reports";

document.addEventListener("DOMContentLoaded", async () => {
  const summaryBody = document.getElementById("librarySummaryBody");
  const detailBody = document.getElementById("libraryDetailBody");
  const detailCount = document.getElementById("detailRecordCount");
  let allBooksData = [];
  let restoredReport = null;

  function syncReportSchoolHeader() {
    const headerLogo = document.getElementById("appHeaderLogo");
    const sidebarSchoolName = document.querySelector(".sidebar-school-name");
    const reportLogo = document.getElementById("reportSchoolLogo");
    const reportSchoolName = document.getElementById("reportSchoolName");
    const reportGeneratedDate = document.getElementById("reportGeneratedDate");

    if (reportLogo && headerLogo?.src) {
      reportLogo.src = headerLogo.src;
    }
    if (reportSchoolName) {
      const name = sidebarSchoolName?.textContent?.trim();
      if (name) reportSchoolName.textContent = name;
    }
    if (reportGeneratedDate) {
      reportGeneratedDate.textContent = new Date().toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    }
  }

  syncReportSchoolHeader();
  window.addEventListener("beforeprint", syncReportSchoolHeader);

  const client = window.supabaseClient || supabaseClient;
  const authContext = typeof window.getAuthContext === "function"
    ? await window.getAuthContext()
    : null;
  let sessionUser = authContext?.user || null;
  if (!sessionUser) {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    sessionUser = sessionData?.session?.user || null;
    if (sessionError || !sessionUser) {
      window.location.href = "/login.html";
      return;
    }
  }
  const authCtx = { user: sessionUser, schoolId: authContext?.profile?.school_id || "" };

  window.printLibraryReport = function () {
    syncReportSchoolHeader();
    ReportsCommon.printReport();
  };

  window.exportLibraryReport = function () {
    const headers = [
      "Book Title",
      "Author",
      "Department",
      "Shelf Location",
      "Total Copies",
      "Available Copies",
      "Currently Borrowed",
      "Returned Copies",
      "Overdue Copies",
      "Status",
    ];

    const rows = allBooksData.map((b) => [
      b.title || "Untitled",
      b.author || "Unknown",
      b.departments?.name || "General",
      b.shelf_location || "N/A",
      b.totalCopies,
      b.availableCopies,
      b.borrowedCopies,
      b.returnedCopies,
      b.overdueCopies,
      b.derivedStatus,
    ]);

    ReportsCommon.exportToCSV("Library_Report", headers, rows);
  };

  const reportsThemeToggle = document.getElementById("reportsThemeToggle");
  if (reportsThemeToggle && !reportsThemeToggle.dataset.themeBound) {
    reportsThemeToggle.dataset.themeBound = "true";
    reportsThemeToggle.addEventListener("click", () => {
      const dark = !document.body.classList.contains("app-dark");
      if (typeof window.setAppTheme === "function") {
        window.setAppTheme(dark);
      } else {
        document.body.classList.toggle("app-dark", dark);
        localStorage.setItem("tHubTheme", dark ? "dark" : "light");
      }
    });
  }

  // Wait for IndexedDB's warm-up, then restore this librarian's report snapshot.
  try {
    await window.thubDBReady;
    const cached = window.libraryPageCache?.readLast(LIBRARY_REPORTS_CACHE_PAGE) ||
      await window.libraryPageCache?.readLastAsync(LIBRARY_REPORTS_CACHE_PAGE);
    if (cached?.data && Array.isArray(cached.data.displayBooks)) {
      restoredReport = cached.data;
      allBooksData = cached.data.allBooksData || cached.data.displayBooks;
      renderSummary(cached.data.displayBooks, cached.data.globals || {});
      renderDetails(cached.data.displayBooks);
    }
  } catch (error) {
    console.warn("Could not restore cached library report:", error);
  }

  // DOM Elements
  const filterDepartment = document.getElementById("filterDepartment");
  const filterStatus = document.getElementById("filterStatus");

  const renderFilteredReport = () => {
    let displayBooks = allBooksData;
    if (filterDepartment?.value) {
      displayBooks = displayBooks.filter((book) => String(book.department_id) === filterDepartment.value);
    }
    if (filterStatus?.value) {
      displayBooks = displayBooks.filter((book) => {
        if (filterStatus.value === "available") return book.availableCopies > 0;
        if (filterStatus.value === "borrowed") return book.borrowedCopies > 0;
        if (filterStatus.value === "overdue") return book.overdueCopies > 0;
        return true;
      });
    }
    renderSummary(displayBooks, (restoredReport?.globals) || {});
    renderDetails(displayBooks);
  };

  if (restoredReport) {
    const departments = [...new Map(allBooksData
      .filter((book) => book.department_id && book.departments?.name)
      .map((book) => [book.department_id, { id: book.department_id, name: book.departments.name }]))
      .values()];
    ReportsCommon.populateSelect(filterDepartment, departments, {
      placeholder: "All Departments",
      valueKey: "id",
      labelKey: "name",
    });

    [filterDepartment, filterStatus].forEach((el) => el?.addEventListener("change", renderFilteredReport));
    subscribeToReportsRealtime();
    return;
  }

  ReportsCommon.populateSelect(filterDepartment, [], {
    placeholder: "All Departments",
    valueKey: "id",
    labelKey: "name",
  });
  [filterDepartment, filterStatus].forEach((el) => el?.addEventListener("change", renderFilteredReport));
  await fetchAndRenderData();
  subscribeToReportsRealtime();

  async function fetchAndRenderData() {
    try {
      let query = client
        .from("books")
        .select(
          `
          id,
          title,
          author,
          book_code,
          total_copies,
          shelf_location,
          status,
          department_id,
          departments (
            id,
            name
          )
        `,
        )
        .order("title", { ascending: true });

      if (authCtx.schoolId) {
        query = query.eq("school_id", authCtx.schoolId);
      }

      const selectedDepartment = filterDepartment?.value;
      const selectedStatus = filterStatus?.value;

      let books = [];
      let borrowings = [];

      if (authCtx.schoolId) {
        const [booksResult, borrowingsResult] = await Promise.all([
          query,
          client
            .from("book_borrowings")
            .select("id, book_id, borrower_id, borrow_date, due_date, return_date, status")
            .eq("school_id", authCtx.schoolId),
        ]);
        if (booksResult.error) throw booksResult.error;
        if (borrowingsResult.error) throw borrowingsResult.error;
        books = booksResult.data || [];
        borrowings = borrowingsResult.data || [];
      } else {
        const { data: fetchedBooks, error } = await query;
        if (error) throw error;
        books = fetchedBooks || [];
        if (books.length > 0) {
          const bookIds = books.map((b) => b.id);
          const { data: fetchedBorrowings, error: borrowError } = await client
            .from("book_borrowings")
            .select("id, book_id, borrower_id, borrow_date, due_date, return_date, status")
            .in("book_id", bookIds);
          if (borrowError) throw borrowError;
          borrowings = fetchedBorrowings || [];
        }
      }

      const departments = [...new Map(books
        .filter((book) => book.department_id && book.departments?.name)
        .map((book) => [book.department_id, { id: book.department_id, name: book.departments.name }]))
        .values()];
      ReportsCommon.populateSelect(filterDepartment, departments, {
        placeholder: "All Departments",
        valueKey: "id",
        labelKey: "name",
      });

      if (books.length === 0) {
        allBooksData = [];
        renderSummary([]);
        renderDetails([]);
        if (authCtx?.user?.id) {
          const emptySnapshot = { allBooksData: [], displayBooks: [], globals: {} };
          restoredReport = emptySnapshot;
          window.libraryPageCache?.write(LIBRARY_REPORTS_CACHE_PAGE, authCtx.user.id, emptySnapshot);
        }
        return;
      }

      const today = new Date().toISOString().split("T")[0];

      // Group borrowings by book_id
      const bookBorrowMap = new Map();
      let totalReturnedAll = 0;
      let totalOverdueAll = 0;
      let totalLostAll = 0;

      (borrowings || []).forEach((b) => {
        if (!bookBorrowMap.has(b.book_id)) {
          bookBorrowMap.set(b.book_id, {
            borrowed: 0,
            returned: 0,
            overdue: 0,
            lost: 0,
          });
        }
        const counts = bookBorrowMap.get(b.book_id);
        const st = (b.status || "").toLowerCase();

        if (st === "returned") {
          counts.returned++;
          totalReturnedAll++;
        } else if (st === "lost") {
          counts.lost++;
          totalLostAll++;
        } else if (st === "overdue" || (st === "borrowed" && b.due_date && b.due_date < today)) {
          counts.overdue++;
          counts.borrowed++;
          totalOverdueAll++;
        } else if (st === "borrowed") {
          counts.borrowed++;
        }
      });

      // Combine book stats
      allBooksData = books.map((b) => {
        const counts = bookBorrowMap.get(b.id) || {
          borrowed: 0,
          returned: 0,
          overdue: 0,
          lost: 0,
        };
        const totalCopies = Number(b.total_copies) || 0;
        const availableCopies = Math.max(0, totalCopies - counts.borrowed);

        let derivedStatus = "available";
        if (availableCopies === 0 && totalCopies > 0) derivedStatus = "borrowed";
        if (counts.overdue > 0) derivedStatus = "overdue";
        if (counts.lost > 0 && totalCopies === 0) derivedStatus = "lost";

        return {
          ...b,
          totalCopies,
          availableCopies,
          borrowedCopies: counts.borrowed,
          returnedCopies: counts.returned,
          overdueCopies: counts.overdue,
          lostCopies: counts.lost,
          derivedStatus,
        };
      });

      // Filter by inventory status if selected
      let displayBooks = allBooksData;
      if (selectedStatus) {
        displayBooks = allBooksData.filter((b) => {
          if (selectedStatus === "available") return b.availableCopies > 0;
          if (selectedStatus === "borrowed") return b.borrowedCopies > 0;
          if (selectedStatus === "overdue") return b.overdueCopies > 0;
          return true;
        });
      }

      const globals = {
        totalReturnedAll,
        totalOverdueAll,
        totalLostAll,
      };

      restoredReport = {
        allBooksData,
        displayBooks,
        globals,
      };

      renderSummary(displayBooks, globals);
      renderDetails(displayBooks);

      if (authCtx?.user?.id) {
        window.libraryPageCache?.write(LIBRARY_REPORTS_CACHE_PAGE, authCtx.user.id, restoredReport);
      }
    } catch (err) {
      console.error("Error fetching library reports:", err);
      if (summaryBody) {
        summaryBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: #dc2626; padding: 20px;">Failed to load library metrics: ${ReportsCommon.escapeHTML(err.message)}</td></tr>`;
      }
      if (detailBody) {
        detailBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: #dc2626; padding: 20px;">Failed to load catalog inventory.</td></tr>`;
      }
    }
  }

  function subscribeToReportsRealtime() {
    if (!client || !authCtx.schoolId) return;
    let active = true;
    let refreshTimer = null;
    let refreshInProgress = false;
    let refreshQueued = false;
    const refresh = async () => {
      if (!active) return;
      if (refreshInProgress) {
        refreshQueued = true;
        return;
      }
      refreshInProgress = true;
      try {
        window.clearSupabaseReadCache?.();
        await fetchAndRenderData();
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
      .channel(`librarian-library-reports:${authCtx.schoolId}:${authCtx.user.id}`)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "books",
        filter: `school_id=eq.${authCtx.schoolId}`,
      }, scheduleRefresh)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "book_borrowings",
        filter: `school_id=eq.${authCtx.schoolId}`,
      }, scheduleRefresh)
      .subscribe((status, error) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("Library reports realtime subscription is unavailable:", error || status);
        }
      });

    document.addEventListener("spa:before-navigate", () => {
      active = false;
      clearTimeout(refreshTimer);
      client.removeChannel(channel);
    }, { once: true });
  }

  function renderSummaryActions() {
    return `
      <div class="report-actions-group">
        <button type="button" class="librarys-report-actions-btn btn-print" title="Print Report" onclick="window.printLibraryReport()">
          <i class="fa-solid fa-print" aria-hidden="true"></i>
          <span>Print</span>
        </button>
        <button type="button" class="librarys-report-actions-btn btn-pdf" title="Export PDF" onclick="window.printLibraryReport()">
          <i class="fa-solid fa-file-pdf" aria-hidden="true"></i>
          <span>PDF</span>
        </button>
        <button type="button" class="librarys-report-actions-btn btn-excel" title="Export Excel" onclick="window.exportLibraryReport()">
          <i class="fa-solid fa-file-excel" aria-hidden="true"></i>
          <span>Excel</span>
        </button>
      </div>
    `;
  }

  function renderSummary(books, globals = {}) {
    if (!summaryBody) return;

    if (!books || books.length === 0) {
      summaryBody.innerHTML = `
        <tr>
          <td>0</td>
          <td>0</td>
          <td>0</td>
          <td>0</td>
          <td>0</td>
          <td class="report-actions-col">${renderSummaryActions()}</td>
        </tr>
      `;
      return;
    }

    let totalCopiesSum = 0;
    let totalBorrowedSum = 0;
    let totalReturnedSum = 0;
    let totalOverdueSum = 0;
    let totalAvailableSum = 0;

    books.forEach((b) => {
      totalCopiesSum += b.totalCopies;
      totalBorrowedSum += b.borrowedCopies;
      totalReturnedSum += b.returnedCopies;
      totalOverdueSum += b.overdueCopies;
      totalAvailableSum += b.availableCopies;
    });

    summaryBody.innerHTML = `
      <tr>
        <td><strong>${ReportsCommon.formatNumber(totalCopiesSum)}</strong> <small class="report-metric-titles">(${books.length} titles)</small></td>
        <td><strong class="report-metric-borrowed">${ReportsCommon.formatNumber(totalBorrowedSum)}</strong></td>
        <td><strong class="report-metric-returned">${ReportsCommon.formatNumber(totalReturnedSum)}</strong></td>
        <td><strong class="report-metric-overdue">${ReportsCommon.formatNumber(totalOverdueSum)}</strong></td>
        <td><span class="status-badge available">${ReportsCommon.formatNumber(totalAvailableSum)}</span></td>
        <td class="report-actions-col">${renderSummaryActions()}</td>
      </tr>
    `;
  }

  function renderDetails(books) {
    if (!detailBody) return;

    if (detailCount) {
      detailCount.textContent = `${books.length} ${books.length === 1 ? "title" : "titles"}`;
    }

    if (!books || books.length === 0) {
      ReportsCommon.renderEmpty(detailBody, 7, "No books found matching the selected filters.");
      return;
    }

    detailBody.innerHTML = books
      .map((item) => {
        const title = item.title || "Untitled";
        const author = item.author || "Unknown";
        const department = item.departments?.name || "General";
        const status = item.derivedStatus || "available";

        return `
          <tr>
            <td><strong>${ReportsCommon.escapeHTML(title)}</strong></td>
            <td>${ReportsCommon.escapeHTML(author)}</td>
            <td>${ReportsCommon.escapeHTML(department)}</td>
            <td>${ReportsCommon.formatNumber(item.totalCopies)}</td>
            <td><strong class="report-cell-available">${ReportsCommon.formatNumber(item.availableCopies)}</strong></td>
            <td><strong class="report-cell-borrowed">${ReportsCommon.formatNumber(item.borrowedCopies)}</strong></td>
            <td><span class="status-badge ${status}">${ReportsCommon.escapeHTML(status)}</span></td>
          </tr>
        `;
      })
      .join("");
  }
});
