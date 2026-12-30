"use client";

import { useState, useEffect } from "react";
import { AdminSidebar } from "./AdminSidebar";
import { AdminHeader } from "./AdminHeader";
import { cn } from "@/lib/utils";
import type { AppUser as User } from "@/lib/auth/types";

// ============================================
// ADMIN LAYOUT CLIENT COMPONENT
// ============================================

interface AdminLayoutClientProps {
  user: User | null;
  children: React.ReactNode;
}

export function AdminLayoutClient({ user, children }: AdminLayoutClientProps) {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  // Check if we're on desktop (lg breakpoint = 1024px)
  useEffect(() => {
    const checkDesktop = () => {
      setIsDesktop(window.innerWidth >= 1024);
    };
    checkDesktop();
    window.addEventListener("resize", checkDesktop);
    return () => window.removeEventListener("resize", checkDesktop);
  }, []);

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Sidebar - Desktop (AdminSidebar already has fixed positioning) */}
      {isDesktop && (
        <AdminSidebar
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        />
      )}

      {/* Mobile Sidebar Overlay */}
      {isMobileMenuOpen && !isDesktop && (
        <div
          className="fixed inset-0 z-[45] bg-black/50"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      {/* Mobile Sidebar */}
      {!isDesktop && (
        <div
          aria-hidden={!isMobileMenuOpen}
          inert={!isMobileMenuOpen}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) {
              setIsMobileMenuOpen(false);
            }
          }}
          className={cn(
            "fixed inset-y-0 left-0 z-[50] w-[260px] transition-transform duration-300",
            isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          <AdminSidebar />
        </div>
      )}

      {/* Main Content - pushed right on desktop */}
      <div
        className="min-h-screen transition-all duration-300"
        style={{ marginLeft: isDesktop ? (isSidebarCollapsed ? "70px" : "260px") : "0" }}
      >
        <AdminHeader user={user} onMenuClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} />
        <main className="p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
