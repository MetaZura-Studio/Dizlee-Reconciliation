/**
 * Configure lanes, run reconciliation, and review match history for a period.
 * Primary workspace for comparing partner and OpCo submitted figures.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { LaneRemindModal } from "@/components/dizlee/lane-remind-modal";
import { ReportFilenameLink } from "@/components/shared/report-filename-link";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  DataTableFrame,
  DataTableHead,
  DataTableRow,
  DataTableTd,
  DataTableTh,
  SortableDataTableTh,
} from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldLabel, Select } from "@/components/ui/field";
import { FilterActions } from "@/components/ui/filter-actions";
import { IconButton } from "@/components/ui/icon-button";
import { IconEye, IconSend } from "@/components/ui/icons";
import { FilterToolbar, PageCard, PageHeader } from "@/components/ui/page";
import { StatusPill } from "@/components/ui/status-pill";
import { ListPagination } from "@/components/ui/list-pagination";
import { ListSearch, OrFiltersDivider } from "@/components/ui/list-search";
import { LoadingOverlay } from "@/components/ui/loading";
import type { ReportFilterOptions } from "@/lib/dizlee/reports";
import type {
  CompareLaneFilters,
  CompareLaneRow,
  CompareLaneSortField,
  CompareLaneStatusFilter,
  ReconciliationHistoryResult,
  ReconciliationHistorySortField,
  ReconciliationSearchBy,
  SortDirection,
} from "@/lib/dizlee/reconciliation";
import {
  consumeCompareFiltersRestore,
  discardCompareFiltersRestore,
  saveCompareFiltersForRestore,
} from "@/lib/dizlee/reconciliation-compare-filters-session";
import { ui } from "@/lib/ui/classes";
import { paginateItems } from "@/lib/ui/list-pagination";
import { nextSortState } from "@/lib/ui/sort";
import { useDebouncedValue } from "@/lib/ui/use-debounced-value";
import {
  getCurrentPeriod,
  getMaxMonthForYear,
  getPeriodYearOptions,
} from "@/lib/platform/period";
import { reportRawFilePreviewUrl } from "@/lib/platform/reports/preview-url";
import { formatAppDateTime, formatAppMonthYear } from "@/lib/platform/format-datetime";
import { formatAppError } from "@/lib/errors/format";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function stateTone(
  state: CompareLaneRow["state"],
): "success" | "info" | "warning" | "neutral" {
  switch (state) {
    case "READY":
      return "success";
    case "IN_PROGRESS":
      return "info";
    case "RECONCILED":
      return "info";
    case "NO_OPCO_REPORT":
    case "NO_PARTNER_REPORT":
    case "MISSING":
      return "warning";
    default:
      return "neutral";
  }
}

function needsReportReminder(state: CompareLaneRow["state"]): boolean {
  return (
    state === "MISSING" ||
    state === "NO_OPCO_REPORT" ||
    state === "NO_PARTNER_REPORT"
  );
}

function lastReminderLabel(lane: CompareLaneRow): string {
  const times = [
    lane.lastOpcoReminderAt,
    lane.lastPartnerReminderAt,
    lane.lastOpcoIntimationAt,
    lane.lastPartnerIntimationAt,
  ].filter((value): value is string => Boolean(value));

  if (times.length === 0) {
    return "No reminders yet";
  }

  const latest = times.sort((a, b) => (a < b ? 1 : -1))[0];
  return `Last notice: ${formatAppDateTime(latest)}`;
}

function buildLaneQuery(filters: CompareLaneFilters): string {
  const params = new URLSearchParams({
    month: String(filters.month),
    year: String(filters.year),
    searchBy: filters.searchBy,
    sortBy: filters.sortBy,
    sortDir: filters.sortDir,
    status: filters.status,
  });
  if (filters.entityId) {
    params.set("entityId", filters.entityId);
  }
  if (filters.search) {
    params.set("search", filters.search);
  }
  return params.toString();
}

type ReconciliationViewProps = {
  initialTab: "compare" | "history";
  initialCompareFilters: CompareLaneFilters;
  initialLanes: CompareLaneRow[];
  initialFilterOptions: ReportFilterOptions;
  initialHistory: ReconciliationHistoryResult;
};

export function ReconciliationView({
  initialTab,
  initialCompareFilters,
  initialLanes,
  initialFilterOptions,
  initialHistory,
}: ReconciliationViewProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"compare" | "history">(initialTab);
  const [month, setMonth] = useState(initialCompareFilters.month);
  const [year, setYear] = useState(initialCompareFilters.year);
  const [searchBy, setSearchBy] = useState<ReconciliationSearchBy>(
    initialCompareFilters.searchBy,
  );
  const [entityId, setEntityId] = useState(initialCompareFilters.entityId ?? "");
  const [laneStatus, setLaneStatus] = useState<CompareLaneStatusFilter>(
    initialCompareFilters.status,
  );
  const [laneSearch, setLaneSearch] = useState(initialCompareFilters.search ?? "");
  const debouncedLaneSearch = useDebouncedValue(laneSearch, 300);
  const [historySearch, setHistorySearch] = useState("");
  const debouncedHistorySearch = useDebouncedValue(historySearch, 300);
  const [historyOpcoId, setHistoryOpcoId] = useState("");
  const [historyPartnerId, setHistoryPartnerId] = useState("");
  const [appliedHistoryFilters, setAppliedHistoryFilters] = useState<{
    month?: number;
    year?: number;
    opcoId?: string;
    partnerId?: string;
  }>({});
  const [compareSortBy, setCompareSortBy] = useState<CompareLaneSortField>(
    initialCompareFilters.sortBy,
  );
  const [compareSortDir, setCompareSortDir] = useState<SortDirection>(
    initialCompareFilters.sortDir,
  );
  const [historySortBy, setHistorySortBy] = useState<ReconciliationHistorySortField>(
    initialHistory.sortBy ?? "runAt",
  );
  const [historySortDir, setHistorySortDir] = useState<SortDirection>(
    initialHistory.sortDir ?? "desc",
  );
  const skipLaneSearchEffect = useRef(true);
  const skipHistorySearchEffect = useRef(true);

  const [lanes, setLanes] = useState(initialLanes);
  const [lanePage, setLanePage] = useState(1);
  const [filterOptions, setFilterOptions] =
    useState<ReportFilterOptions>(initialFilterOptions);
  const [history, setHistory] = useState(initialHistory);
  const pagedLanes = paginateItems(lanes, lanePage);

  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remindLane, setRemindLane] = useState<CompareLaneRow | null>(null);
  const [reconcilingLabel, setReconcilingLabel] = useState<string | null>(null);

  const openReconciliationResult = (
    id: number | string,
    options?: { preserveCompareFilters?: boolean },
  ) => {
    if (options?.preserveCompareFilters) {
      saveCompareFiltersForRestore({
        month,
        year,
        searchBy,
        entityId: entityId || undefined,
        search: laneSearch.trim() || undefined,
        status: laneStatus,
        sortBy: compareSortBy,
        sortDir: compareSortDir,
      });
    }
    router.push(`/dizlee/reconciliation/${id}`);
  };

  const loadLanes = useCallback(async (filters: CompareLaneFilters) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/dizlee/reconciliation/lanes?${buildLaneQuery(filters)}`,
      );
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(formatAppError(payload, "Failed to load lanes"));
      }
      setLanes(payload.data as CompareLaneRow[]);
      setLanePage(1);
      setFilterOptions(payload.filterOptions as ReportFilterOptions);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Failed to load lanes",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHistory = useCallback(
    async (
      page = 1,
      filters: {
        month?: number;
        year?: number;
        opcoId?: string;
        partnerId?: string;
      } = appliedHistoryFilters,
      search = debouncedHistorySearch,
      sortBy = historySortBy,
      sortDir = historySortDir,
    ) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          sortBy,
          sortDir,
        });
        if (filters.month) {
          params.set("month", String(filters.month));
        }
        if (filters.year) {
          params.set("year", String(filters.year));
        }
        const term = search.trim();
        if (term) {
          params.set("search", term);
        } else {
          if (filters.opcoId) {
            params.set("opcoId", filters.opcoId);
          }
          if (filters.partnerId) {
            params.set("partnerId", filters.partnerId);
          }
        }
        const response = await fetch(
          `/api/dizlee/reconciliation/history?${params}`,
        );
        const payload = await response.json();
        if (!response.ok) {
          throw new Error(formatAppError(payload, "Failed to load history"));
        }
        const data = payload.data as ReconciliationHistoryResult;
        setHistory(data);
        setHistorySortBy(data.sortBy);
        setHistorySortDir(data.sortDir);
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Failed to load history",
        );
      } finally {
        setLoading(false);
      }
    },
    [appliedHistoryFilters, debouncedHistorySearch, historySortBy, historySortDir],
  );

  const applyCompareFilters = () => {
    if (laneSearch) {
      skipLaneSearchEffect.current = true;
      setLaneSearch("");
    }
    void loadLanes({
      month,
      year,
      searchBy,
      entityId: entityId || undefined,
      search: undefined,
      status: laneStatus,
      sortBy: compareSortBy,
      sortDir: compareSortDir,
    });
  };

  const clearCompareFilters = () => {
    const period = getCurrentPeriod();
    skipLaneSearchEffect.current = true;
    setLaneSearch("");
    setMonth(period.month);
    setYear(period.year);
    setSearchBy("opco");
    setEntityId("");
    setLaneStatus("all");
    setCompareSortBy(initialCompareFilters.sortBy);
    setCompareSortDir(initialCompareFilters.sortDir);
    void loadLanes({
      month: period.month,
      year: period.year,
      searchBy: "opco",
      entityId: undefined,
      search: undefined,
      status: "all",
      sortBy: initialCompareFilters.sortBy,
      sortDir: initialCompareFilters.sortDir,
    });
  };

  const applyHistoryFilters = () => {
    if (historySearch) {
      skipHistorySearchEffect.current = true;
      setHistorySearch("");
    }
    const next = {
      month,
      year,
      opcoId: historyOpcoId || undefined,
      partnerId: historyPartnerId || undefined,
    };
    setAppliedHistoryFilters(next);
    void loadHistory(1, next, "");
  };

  const clearHistoryFilters = () => {
    const period = getCurrentPeriod();
    skipHistorySearchEffect.current = true;
    setHistorySearch("");
    setMonth(period.month);
    setYear(period.year);
    setHistoryOpcoId("");
    setHistoryPartnerId("");
    const defaultSortBy = initialHistory.sortBy ?? "runAt";
    const defaultSortDir = initialHistory.sortDir ?? "desc";
    setHistorySortBy(defaultSortBy);
    setHistorySortDir(defaultSortDir);
    const next = {
      month: period.month,
      year: period.year,
      opcoId: undefined,
      partnerId: undefined,
    };
    setAppliedHistoryFilters(next);
    void loadHistory(1, next, "", defaultSortBy, defaultSortDir);
  };

  const refreshCompare = () => {
    const term = debouncedLaneSearch.trim();
    void loadLanes({
      month,
      year,
      searchBy,
      entityId: term ? undefined : entityId || undefined,
      search: term || undefined,
      status: laneStatus,
      sortBy: compareSortBy,
      sortDir: compareSortDir,
    });
  };

  const refreshHistory = () => {
    void loadHistory(
      history.page,
      appliedHistoryFilters,
      debouncedHistorySearch,
    );
  };

  const applyCompareSort = (field: CompareLaneSortField) => {
    const next = nextSortState(compareSortBy, compareSortDir, field);
    setCompareSortBy(next.sortBy);
    setCompareSortDir(next.sortDir);
    void loadLanes({
      month,
      year,
      searchBy,
      entityId: laneSearch.trim() ? undefined : entityId || undefined,
      search: laneSearch.trim() || undefined,
      status: laneStatus,
      sortBy: next.sortBy,
      sortDir: next.sortDir,
    });
  };

  const applyHistorySort = (field: ReconciliationHistorySortField) => {
    const next = nextSortState(historySortBy, historySortDir, field);
    setHistorySortBy(next.sortBy);
    setHistorySortDir(next.sortDir);
    void loadHistory(
      1,
      appliedHistoryFilters,
      debouncedHistorySearch,
      next.sortBy,
      next.sortDir,
    );
  };

  // Debounced lane search — intentionally omit sort/status/period (Apply / sort handlers load those).
  useEffect(() => {
    if (initialTab === "compare") {
      discardCompareFiltersRestore();
    }
  }, [initialTab]);

  useEffect(() => {
    if (skipLaneSearchEffect.current) {
      skipLaneSearchEffect.current = false;
      return;
    }
    if (activeTab !== "compare") {
      return;
    }
    const term = debouncedLaneSearch.trim();
    const timer = window.setTimeout(() => {
      void loadLanes({
        month,
        year,
        searchBy,
        entityId: term ? undefined : entityId || undefined,
        search: term || undefined,
        status: laneStatus,
        sortBy: compareSortBy,
        sortDir: compareSortDir,
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [debouncedLaneSearch, loadLanes, activeTab]); // eslint-disable-line react-hooks/exhaustive-deps -- live search only

  useEffect(() => {
    if (skipHistorySearchEffect.current) {
      skipHistorySearchEffect.current = false;
      return;
    }
    if (activeTab !== "history") {
      return;
    }
    const term = debouncedHistorySearch.trim();
    const timer = window.setTimeout(() => {
      void loadHistory(1, appliedHistoryFilters, term);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- live search only
  }, [debouncedHistorySearch, activeTab]);

  const runReconciliation = async (lane: CompareLaneRow) => {
    const key = `${lane.opcoId}-${lane.partnerId}`;
    setActionId(key);
    setReconcilingLabel(`${lane.opcoName} / ${lane.partnerName}`);
    setError(null);
    try {
      const response = await fetch("/api/dizlee/reconciliation/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          month: lane.period.month,
          year: lane.period.year,
          opcoId: lane.opcoId,
          partnerId: lane.partnerId,
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(formatAppError(payload, "Failed to run reconciliation"));
      }
      const reconciliationId = payload.data.id as number;
      openReconciliationResult(reconciliationId, {
        preserveCompareFilters: true,
      });
    } catch (runError) {
      setError(
        runError instanceof Error ? runError.message : "Failed to run reconciliation",
      );
    } finally {
      setActionId(null);
      setReconcilingLabel(null);
    }
  };

  useEffect(() => {
    const handleFocus = () => {
      if (activeTab === "compare") {
        const term = debouncedLaneSearch.trim();
        void loadLanes({
          month,
          year,
          searchBy,
          entityId: term ? undefined : entityId || undefined,
          search: term || undefined,
          status: laneStatus,
          sortBy: compareSortBy,
          sortDir: compareSortDir,
        });
      } else {
        void loadHistory(history.page, appliedHistoryFilters);
      }
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [
    activeTab,
    appliedHistoryFilters,
    compareSortBy,
    compareSortDir,
    debouncedLaneSearch,
    entityId,
    history.page,
    laneStatus,
    loadHistory,
    loadLanes,
    month,
    searchBy,
    year,
  ]);

  const yearOptions = getPeriodYearOptions();
  const maxMonth = getMaxMonthForYear(year);

  const entityOptions =
    searchBy === "opco" ? filterOptions.opcos : filterOptions.partners;

  return (
    <div className={reconcilingLabel ? "cursor-wait" : undefined}>
      {reconcilingLabel ? (
        <div
          className="fixed inset-0 z-[60] flex cursor-wait items-center justify-center bg-black/50 p-4"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <div className="w-full max-w-md rounded-[28px] border border-border bg-surface p-6 shadow-[var(--shadow-md)] text-center shadow-xl">
            <div
              className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-border-strong border-t-primary"
              aria-hidden="true"
            />
            <h2 className="mt-4 text-lg font-semibold text-foreground">
              Reconciliation in progress
            </h2>
            <p className="mt-2 text-sm text-foreground-muted">
              Comparing OpCo and Partner reports for{" "}
              <span className="font-medium text-foreground">{reconcilingLabel}</span>.
              Please wait…
            </p>
          </div>
        </div>
      ) : null}

      <PageCard>
        <PageHeader title="Reconciliation" />

        <div className="mb-5 flex flex-wrap gap-2 border-b border-border pb-3">
          {[
            { id: "compare" as const, label: "Compare Reports" },
            { id: "history" as const, label: "History" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                router.replace(
                  tab.id === "history"
                    ? "/dizlee/reconciliation?tab=history"
                    : "/dizlee/reconciliation?tab=compare",
                );
                if (tab.id === "history") {
                  setError(null);
                  setAppliedHistoryFilters({});
                  skipHistorySearchEffect.current = true;
                  setHistorySearch("");
                  void loadHistory(1, {}, "");
                  return;
                }

                const restored = consumeCompareFiltersRestore();
                if (!restored) {
                  return;
                }
                skipLaneSearchEffect.current = true;
                setMonth(restored.month);
                setYear(restored.year);
                setSearchBy(restored.searchBy);
                setEntityId(restored.entityId ?? "");
                setLaneStatus(restored.status);
                setLaneSearch(restored.search ?? "");
                setCompareSortBy(restored.sortBy);
                setCompareSortDir(restored.sortDir);
                setError(null);
                void loadLanes(restored);
              }}
              className={
                activeTab === tab.id
                  ? "rounded-lg border border-primary/25 bg-primary-muted px-3.5 py-1.5 text-sm font-semibold text-primary"
                  : "rounded-lg border border-transparent px-3.5 py-1.5 text-sm font-medium text-foreground-muted hover:bg-surface-muted hover:text-foreground"
              }
            >
              {tab.label}
            </button>
          ))}
        </div>

        {error ? <p className={`mt-6 ${ui.alertError}`}>{error}</p> : null}

        {activeTab === "compare" ? (
          <>
            <ListSearch
              className="mt-6"
              value={laneSearch}
              onChange={(value) => {
                setLaneSearch(value);
                if (value.trim()) {
                  setEntityId("");
                }
              }}
              placeholder="OpCo or Partner name"
            />

            <OrFiltersDivider />

            <FilterToolbar className="mt-4">
              <div className="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                <label className="text-sm">
                  <FieldLabel>Period (month)</FieldLabel>
                  <Select
                    value={month}
                    onChange={(event) => setMonth(Number(event.target.value))}
                  >
                    {MONTHS.slice(0, maxMonth).map((name, index) => (
                      <option key={name} value={index + 1}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>Year</FieldLabel>
                  <Select
                    value={year}
                    onChange={(event) => {
                const nextYear = Number(event.target.value);
                setYear(nextYear);
                const capped = getMaxMonthForYear(nextYear);
                if (month > capped) setMonth(capped);
              }}
                  >
                    {yearOptions.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>Status</FieldLabel>
                  <Select
                    value={laneStatus}
                    onChange={(event) =>
                      setLaneStatus(event.target.value as CompareLaneStatusFilter)
                    }
                  >
                    <option value="all">All</option>
                    <option value="READY">Ready to process</option>
                    <option value="IN_PROGRESS">In progress</option>
                    <option value="NO_OPCO_REPORT">Waiting for OpCo</option>
                    <option value="NO_PARTNER_REPORT">Waiting for Partner</option>
                    <option value="MISSING">Waiting for both</option>
                    <option value="RECONCILED">Already reconciled</option>
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>Search by</FieldLabel>
                  <Select
                    value={searchBy}
                    onChange={(event) => {
                      setSearchBy(event.target.value as ReconciliationSearchBy);
                      setEntityId("");
                    }}
                  >
                    <option value="opco">OpCo reports</option>
                    <option value="partner">Partner reports</option>
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>{searchBy === "opco" ? "OpCo" : "Partner"}</FieldLabel>
                  <Select
                    value={entityId}
                    onChange={(event) => setEntityId(event.target.value)}
                  >
                    <option value="">All</option>
                    {entityOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <FilterActions
                onApply={applyCompareFilters}
                onClear={clearCompareFilters}
                onRefresh={refreshCompare}
                loading={loading}
              />
            </FilterToolbar>

            <LoadingOverlay active={loading} className="mt-6 min-h-[12rem]" label="Loading pairs…">
              {pagedLanes.total > 0 ? (
                <div className="space-y-4">
                  <DataTableFrame>
                    <DataTable>
                      <DataTableHead>
                        <tr>
                          <SortableDataTableTh
                            label="Period"
                            active={compareSortBy === "period"}
                            direction={compareSortDir}
                            onSort={() => applyCompareSort("period")}
                            align="center"
                          />
                          <SortableDataTableTh
                            label="OpCo"
                            active={compareSortBy === "opco"}
                            direction={compareSortDir}
                            onSort={() => applyCompareSort("opco")}
                          />
                          <SortableDataTableTh
                            label="Partner"
                            active={compareSortBy === "partner"}
                            direction={compareSortDir}
                            onSort={() => applyCompareSort("partner")}
                          />
                          <DataTableTh>OpCo report</DataTableTh>
                          <DataTableTh>Partner report</DataTableTh>
                          <DataTableTh align="center">State</DataTableTh>
                          <DataTableTh>Outcome</DataTableTh>
                          <DataTableTh align="center">Actions</DataTableTh>
                        </tr>
                      </DataTableHead>
                      <tbody>
                        {pagedLanes.items.map((lane) => {
                          const key = `${lane.opcoId}-${lane.partnerId}`;
                          const busy = actionId === key || Boolean(reconcilingLabel);
                          return (
                            <DataTableRow key={key}>
                              <DataTableTd className="text-foreground-muted" align="center">
                                {formatAppMonthYear(lane.period.month, lane.period.year)}
                              </DataTableTd>
                              <DataTableTd>{lane.opcoName}</DataTableTd>
                              <DataTableTd>{lane.partnerName}</DataTableTd>
                              <DataTableTd className="text-foreground-muted">
                                <ReportFilenameLink
                                  filename={lane.opcoReportFilename}
                                  href={
                                    lane.opcoReportId
                                      ? reportRawFilePreviewUrl(
                                          "dizlee",
                                          lane.opcoReportId as string,
                                        )
                                      : undefined
                                  }
                                />
                              </DataTableTd>
                              <DataTableTd className="text-foreground-muted">
                                <ReportFilenameLink
                                  filename={lane.partnerReportFilename}
                                  href={
                                    lane.partnerReportId
                                      ? reportRawFilePreviewUrl(
                                          "dizlee",
                                          lane.partnerReportId as string,
                                        )
                                      : undefined
                                  }
                                />
                              </DataTableTd>
                              <DataTableTd align="center">
                                <StatusPill tone={stateTone(lane.state)}>
                                  {lane.state.replaceAll("_", " ")}
                                </StatusPill>
                              </DataTableTd>
                              <DataTableTd className="text-foreground-muted">
                                {lane.outcome ?? "—"}
                              </DataTableTd>
                              <DataTableTd align="center">
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                  {lane.canRun ? (
                                    <Button
                                      disabled={busy}
                                      onClick={() => void runReconciliation(lane)}
                                      className="h-8 px-3 text-xs"
                                      title={
                                        lane.state === "NO_PARTNER_REPORT"
                                          ? "Use OpCo amounts as final until Partner uploads; you can re-run later"
                                          : undefined
                                      }
                                    >
                                      {lane.state === "NO_PARTNER_REPORT"
                                        ? "Reconcile with OpCo"
                                        : "Run reconciliation"}
                                    </Button>
                                  ) : null}
                                  {needsReportReminder(lane.state) ? (
                                    <IconButton
                                      label={
                                        lane.notificationCount > 0
                                          ? `Remind… · ${lastReminderLabel(lane)} · ${lane.notificationCount} prior notice${lane.notificationCount === 1 ? "" : "s"}`
                                          : `Remind… · ${lastReminderLabel(lane)}`
                                      }
                                      onClick={() => setRemindLane(lane)}
                                    >
                                      <IconSend />
                                    </IconButton>
                                  ) : null}
                                  {lane.reconciliationId ? (
                                    <IconButton
                                      label="View result"
                                      onClick={() =>
                                        openReconciliationResult(
                                          lane.reconciliationId as string,
                                          { preserveCompareFilters: true },
                                        )
                                      }
                                    >
                                      <IconEye />
                                    </IconButton>
                                  ) : null}
                                </div>
                              </DataTableTd>
                            </DataTableRow>
                          );
                        })}
                      </tbody>
                    </DataTable>
                  </DataTableFrame>

                  <ListPagination
                    total={pagedLanes.total}
                    page={pagedLanes.page}
                    totalPages={pagedLanes.totalPages}
                    noun="pair"
                    onPageChange={setLanePage}
                    loading={loading}
                  />
                </div>
              ) : (
                <EmptyState
                  title="No pairs found"
                  description="Adjust period, status, or search filters to see linked OpCo–Partner pairs."
                />
              )}
            </LoadingOverlay>
          </>
        ) : (
          <>
            <ListSearch
              className="mt-6"
              value={historySearch}
              onChange={(value) => {
                setHistorySearch(value);
                if (value.trim()) {
                  setHistoryOpcoId("");
                  setHistoryPartnerId("");
                }
              }}
              placeholder="OpCo, Partner, status, or run by"
            />

            <OrFiltersDivider />

            <FilterToolbar className="mt-4">
              <div className="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-sm">
                  <FieldLabel>Period (month)</FieldLabel>
                  <Select
                    value={month}
                    onChange={(event) => setMonth(Number(event.target.value))}
                  >
                    {MONTHS.slice(0, maxMonth).map((name, index) => (
                      <option key={name} value={index + 1}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>Year</FieldLabel>
                  <Select
                    value={year}
                    onChange={(event) => {
                      const nextYear = Number(event.target.value);
                      setYear(nextYear);
                      const capped = getMaxMonthForYear(nextYear);
                      if (month > capped) setMonth(capped);
                    }}
                  >
                    {yearOptions.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>OpCo</FieldLabel>
                  <Select
                    value={historyOpcoId}
                    onChange={(event) => setHistoryOpcoId(event.target.value)}
                  >
                    <option value="">All OpCos</option>
                    {filterOptions.opcos.map((opco) => (
                      <option key={opco.id} value={opco.id}>
                        {opco.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="text-sm">
                  <FieldLabel>Partner</FieldLabel>
                  <Select
                    value={historyPartnerId}
                    onChange={(event) => setHistoryPartnerId(event.target.value)}
                  >
                    <option value="">All Partners</option>
                    {filterOptions.partners.map((partner) => (
                      <option key={partner.id} value={partner.id}>
                        {partner.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <FilterActions
                onApply={applyHistoryFilters}
                onClear={clearHistoryFilters}
                onRefresh={refreshHistory}
                loading={loading}
              />
            </FilterToolbar>

            <LoadingOverlay active={loading} className="mt-6 min-h-[12rem]" label="Loading history…">
            {history.items.length > 0 ? (
              <div className="space-y-4">
                <DataTableFrame>
                  <DataTable>
                    <DataTableHead>
                      <tr>
                        <SortableDataTableTh
                          label="Period"
                          active={historySortBy === "period"}
                          direction={historySortDir}
                          onSort={() => applyHistorySort("period")}
                          align="center"
                        />
                        <SortableDataTableTh
                          label="OpCo"
                          active={historySortBy === "opco"}
                          direction={historySortDir}
                          onSort={() => applyHistorySort("opco")}
                        />
                        <SortableDataTableTh
                          label="Partner"
                          active={historySortBy === "partner"}
                          direction={historySortDir}
                          onSort={() => applyHistorySort("partner")}
                        />
                        <DataTableTh align="center">Status</DataTableTh>
                        <DataTableTh align="right">Matched</DataTableTh>
                        <DataTableTh align="right">Unmatched</DataTableTh>
                        <SortableDataTableTh
                          label="Run at"
                          active={historySortBy === "runAt"}
                          direction={historySortDir}
                          onSort={() => applyHistorySort("runAt")}
                          align="center"
                        />
                        <DataTableTh align="center">Action</DataTableTh>
                      </tr>
                    </DataTableHead>
                    <tbody>
                      {history.items.map((row) => (
                        <DataTableRow key={row.id}>
                          <DataTableTd className="text-foreground-muted" align="center">
                            {formatAppMonthYear(row.period.month, row.period.year)}
                          </DataTableTd>
                          <DataTableTd>{row.opcoName}</DataTableTd>
                          <DataTableTd>{row.partnerName}</DataTableTd>
                          <DataTableTd className="text-foreground-muted" align="center">
                            {row.status}
                          </DataTableTd>
                          <DataTableTd align="right" className="text-foreground-muted">
                            {row.matchedCount}
                          </DataTableTd>
                          <DataTableTd align="right" className="text-foreground-muted">
                            {row.unmatchedCount}
                          </DataTableTd>
                          <DataTableTd className="text-foreground-muted" align="center">
                            {formatAppDateTime(row.runAt)}
                          </DataTableTd>
                          <DataTableTd align="center">
                            <IconButton
                              label="View result"
                              onClick={() => openReconciliationResult(row.id)}
                            >
                              <IconEye />
                            </IconButton>
                          </DataTableTd>
                        </DataTableRow>
                      ))}
                    </tbody>
                  </DataTable>
                </DataTableFrame>
                <ListPagination
                  total={history.totalCount}
                  page={history.page}
                  totalPages={history.totalPages}
                  noun="record"
                  onPageChange={(page) => void loadHistory(page)}
                  loading={loading}
                />
              </div>
            ) : (
              <EmptyState
                title="No reconciliation history"
                description="Adjust period or OpCo/Partner filters, or run reconciliation on a ready pair."
              />
            )}
            </LoadingOverlay>
          </>
        )}
      </PageCard>

      {remindLane ? (
        <LaneRemindModal
          lane={remindLane}
          month={month}
          year={year}
          onClose={() => setRemindLane(null)}
          onSent={() => {
            void loadLanes({
              month,
              year,
              searchBy,
              entityId: debouncedLaneSearch.trim()
                ? undefined
                : entityId || undefined,
              search: debouncedLaneSearch.trim() || undefined,
              status: laneStatus,
              sortBy: compareSortBy,
              sortDir: compareSortDir,
            });
          }}
        />
      ) : null}
    </div>
  );
}
