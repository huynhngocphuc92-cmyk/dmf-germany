"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { signInWithPassword } from "@/lib/auth/service";
import { destroyCurrentSession, getSessionUser } from "@/lib/auth/session";

export async function login(formData: FormData) {
  const email = String(formData.get("email") || "").trim();
  const password = String(formData.get("password") || "");

  if (!email || !password) {
    return { error: "Bitte E-Mail und Passwort eingeben." };
  }

  const { user, errorCode } = await signInWithPassword(email, password);
  if (errorCode === "invalid_credentials") {
    return { error: "E-Mail oder Passwort ist falsch." };
  }
  if (errorCode === "email_not_confirmed") {
    return { error: "E-Mail-Adresse wurde noch nicht bestätigt." };
  }
  if (errorCode || !user) {
    return { error: "Anmeldung derzeit nicht möglich. Bitte versuchen Sie es später erneut." };
  }

  if (!isAdminUser(user)) {
    await destroyCurrentSession();
    return { error: "Für dieses Konto ist kein Administratorzugang freigeschaltet." };
  }

  revalidatePath("/", "layout");
  redirect("/admin");
}

export async function signOut(): Promise<void> {
  await destroyCurrentSession();
  revalidatePath("/", "layout");
  redirect("/login");
}

export async function getCurrentUser() {
  return getSessionUser();
}
