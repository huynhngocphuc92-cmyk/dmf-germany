import { NextResponse, type NextRequest } from "next/server";
import { isAdminUser } from "./admin-policy";
import { getSessionUserFromRequest, SESSION_COOKIE_NAME } from "./session";

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const requiresAuthCheck =
    pathname.startsWith("/admin") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/portal") ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/api/admin");

  const hasSessionCookie = Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!requiresAuthCheck) {
    return NextResponse.next({ request });
  }

  const user = hasSessionCookie ? await getSessionUserFromRequest(request) : null;
  const isAuthenticated = Boolean(user && !user.is_anonymous);
  const isAdmin = isAuthenticated && isAdminUser(user);
  const isPortalPublicAuthRoute =
    pathname === "/portal/login" ||
    pathname === "/portal/register" ||
    pathname.startsWith("/portal/login/") ||
    pathname.startsWith("/portal/register/");

  if (
    !isAuthenticated &&
    (pathname === "/portal" || pathname.startsWith("/portal/")) &&
    !isPortalPublicAuthRoute
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/portal/login";
    return NextResponse.redirect(url);
  }

  if (isAuthenticated && isPortalPublicAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/portal";
    return NextResponse.redirect(url);
  }

  // Page redirects are a UX guard; each private action/API verifies access independently.
  if (!isAdmin && pathname.startsWith("/admin")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  // Non-admin users stay on /login to avoid a redirect loop.
  if (isAdmin && pathname === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/admin";
    return NextResponse.redirect(url);
  }

  return NextResponse.next({ request });
}
