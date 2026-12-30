"use server";

import { requireAdmin } from "@/lib/auth/admin";
import { isProductionDeploy } from "@/lib/env/runtime";
import { submitIndexNowBatch } from "@/lib/seo/indexnow";

export async function notifySearchEngines(): Promise<string> {
  await requireAdmin();
  if (!isProductionDeploy()) return "Chỉ có thể gửi trên website chính thức.";
  try {
    const result = await submitIndexNowBatch();
    if (result.ok)
      return `IndexNow đã nhận ${result.urlCount} địa chỉ công khai. Công cụ tìm kiếm sẽ tự quyết định việc lập chỉ mục.`;
  } catch {
    // No contact details, request bodies or external response data in the UI.
  }
  return "Không thể gửi danh sách đến IndexNow. Vui lòng thử lại sau.";
}
