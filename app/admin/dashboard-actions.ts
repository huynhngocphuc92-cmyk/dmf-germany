"use server";

import { requireAdmin } from "@/lib/auth/admin";
import { listAdminCandidates } from "@/lib/db/candidates";
import type { Candidate, CandidateCategory } from "./candidates/types";

export interface DashboardStats {
  totalCandidates: number;
  newApplications: number;
  visaReady: number;
  featuredCount: number;
  successRate: number;
  categoryDistribution: CategoryCount[];
  monthlyData: MonthlyCount[];
  recentCandidates: Candidate[];
}

export interface CategoryCount {
  category: CandidateCategory;
  count: number;
  label: string;
}

export interface MonthlyCount {
  month: string;
  azubi: number;
  skilled: number;
  seasonal: number;
  total: number;
}

export async function getDashboardStats(): Promise<{
  data: DashboardStats | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const allCandidates = await listAdminCandidates();

    const totalCandidates = allCandidates.length;
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const newApplications = allCandidates.filter(
      (c) => new Date(c.created_at) >= thirtyDaysAgo
    ).length;
    const visaReady = allCandidates.filter((c) => c.visa_status === true).length;
    const featuredCount = allCandidates.filter((c) => c.is_featured === true).length;
    const successRate = totalCandidates > 0 ? Math.round((visaReady / totalCandidates) * 100) : 0;

    const categoryDistribution: CategoryCount[] = [
      {
        category: "azubi",
        count: allCandidates.filter((c) => c.category === "azubi").length,
        label: "Auszubildende",
      },
      {
        category: "skilled",
        count: allCandidates.filter((c) => c.category === "skilled").length,
        label: "Fachkräfte",
      },
      {
        category: "seasonal",
        count: allCandidates.filter((c) => c.category === "seasonal").length,
        label: "Saisonkräfte",
      },
    ];

    return {
      data: {
        totalCandidates,
        newApplications,
        visaReady,
        featuredCount,
        successRate,
        categoryDistribution,
        monthlyData: getMonthlyData(allCandidates),
        recentCandidates: allCandidates.slice(0, 5),
      },
      error: null,
    };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { data: null, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

function getMonthlyData(candidates: Candidate[]): MonthlyCount[] {
  const months: MonthlyCount[] = [];
  const now = new Date();

  for (let i = 5; i >= 0; i--) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthKey = date.toISOString().slice(0, 7);
    const monthLabel = date.toLocaleDateString("de-DE", { month: "short" });
    const monthCandidates = candidates.filter((c) => c.created_at?.slice(0, 7) === monthKey);

    months.push({
      month: monthLabel,
      azubi: monthCandidates.filter((c) => c.category === "azubi").length,
      skilled: monthCandidates.filter((c) => c.category === "skilled").length,
      seasonal: monthCandidates.filter((c) => c.category === "seasonal").length,
      total: monthCandidates.length,
    });
  }

  return months;
}

export async function getMockDashboardStats(): Promise<DashboardStats> {
  return {
    totalCandidates: 156,
    newApplications: 23,
    visaReady: 48,
    featuredCount: 12,
    successRate: 31,
    categoryDistribution: [
      { category: "azubi", count: 45, label: "Auszubildende" },
      { category: "skilled", count: 78, label: "Fachkräfte" },
      { category: "seasonal", count: 33, label: "Saisonkräfte" },
    ],
    monthlyData: [
      { month: "Aug", azubi: 5, skilled: 12, seasonal: 8, total: 25 },
      { month: "Sep", azubi: 8, skilled: 15, seasonal: 6, total: 29 },
      { month: "Okt", azubi: 12, skilled: 18, seasonal: 10, total: 40 },
      { month: "Nov", azubi: 7, skilled: 14, seasonal: 5, total: 26 },
      { month: "Dez", azubi: 10, skilled: 20, seasonal: 8, total: 38 },
      { month: "Jan", azubi: 6, skilled: 16, seasonal: 4, total: 26 },
    ],
    recentCandidates: [],
  };
}
