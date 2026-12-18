import { useSyncExternalStore } from "react";

/** A tiny client router: four pages, the path decides. In-app moves use navigate(); everything else is a plain link. */
const subscribe = (fn: () => void) => {
  window.addEventListener("popstate", fn);
  return () => window.removeEventListener("popstate", fn);
};

export const usePath = (): string => useSyncExternalStore(subscribe, () => window.location.pathname, () => "/");

let focusPending = false;

/** True once after an in-app move: the new page's h1 should take focus, so screen readers hear where they are. */
export function takeFocusRequest(): boolean {
  const pending = focusPending;
  focusPending = false;
  return pending;
}

export function navigate(to: string): void {
  focusPending = true;
  window.history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export type Route =
  | { page: "home" }
  | { page: "signup" }
  | { page: "family"; token: string }
  | { page: "judge"; runId: string }
  | { page: "not_found" };

export function routeOf(path: string): Route {
  if (path === "/" || path === "/index.html") return { page: "home" };
  if (path === "/sign-up" || path === "/sign-up/") return { page: "signup" };
  const family = /^\/family\/([^/]+)\/?$/.exec(path);
  if (family) return { page: "family", token: family[1] as string };
  const judge = /^\/judge\/([^/]+)\/?$/.exec(path);
  if (judge) return { page: "judge", runId: judge[1] as string };
  return { page: "not_found" };
}
