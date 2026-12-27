import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeLocalReturnTo } from "./return-to";
import { getSession } from "./session";

/** A form that is sent after the session ended goes back to its own page after signing in, where the entry is offered again. */
async function signInPath() {
  const request = await headers();
  if (!request.get("next-action")) return "/login";
  let page: string;
  try {
    const { pathname, search } = new URL(request.get("referer") ?? "");
    page = safeLocalReturnTo(`${pathname}${search}`);
  } catch {
    return "/login";
  }
  return `/login?ended=1&returnTo=${encodeURIComponent(page)}`;
}

export async function requireUser() {
  const session = await getSession();
  if (!session) redirect(await signInPath());
  return session;
}
