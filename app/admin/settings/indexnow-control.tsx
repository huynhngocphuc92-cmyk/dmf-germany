"use client";

import { useActionState } from "react";
import { notifySearchEngines } from "./actions";

export function IndexNowControl() {
  const [message, submit, pending] = useActionState(async () => notifySearchEngines(), "");
  return (
    <form action={submit} className="space-y-2">
      <button
        type="submit"
        disabled={pending}
        className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
      >
        {pending ? "Đang gửi…" : "Gửi danh sách trang đến IndexNow"}
      </button>
      <p aria-live="polite" className="text-sm text-slate-600">
        {message}
      </p>
    </form>
  );
}
