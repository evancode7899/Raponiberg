"use client";

import { useEffect, useId } from "react";

/**
 * Edits not saved yet, so leaving them asks first: closing or reloading the window (the
 * browser's own question), a link, a key or a command to another page, and, for edits that
 * live in one tab of a page, switching tabs. The browser's Back button can't be asked.
 */
type Edits = { what: string; scope: "page" | "tab" };
const open = new Map<string, Edits>();

type Ask = (q: { title: string; body: string; confirm: string; danger: boolean }) => Promise<boolean>;
let asker: Ask = async (q) => window.confirm(`${q.title} ${q.body}`);
/** The app's own dialog (Feedback.tsx) asks once it's there. */
export const askLeavingWith = (ask: Ask) => void (asker = ask);

/** The unsaved edits that going there would lose. */
export function lostBy(to: "tab" | "page"): Edits[] {
  return [...open.values()].filter((e) => to === "page" || e.scope === "tab");
}

/** Runs `go`, first asking when it would lose unsaved edits. */
export function leaving(to: "tab" | "page", go: () => void): void {
  const lost = lostBy(to);
  if (!lost.length) return go();
  void asker({ title: "Leave without saving?", body: `Your changes to ${lost.map((e) => e.what).join(" and ")} aren't saved.`, confirm: "Leave without saving", danger: true }).then((yes) => {
    if (yes) go();
  });
}

/** Where a link goes from here: another page, another tab of this one, or nowhere that loses anything. */
export function linkLeaves(href: string, here: string): "page" | "tab" | null {
  const to = new URL(href, here);
  const at = new URL(here);
  if (to.origin !== at.origin) return "page";
  if (to.pathname !== at.pathname) return "page";
  return to.searchParams.get("tab") !== at.searchParams.get("tab") ? "tab" : null;
}

let listening = false;
let answered: HTMLAnchorElement | null = null;

const onUnload = (e: BeforeUnloadEvent) => {
  if (open.size) e.preventDefault();
};
/** Ahead of the link's own handler (capture), so a no leaves the page as it was. */
const onClick = (e: MouseEvent) => {
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || answered === a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const to = linkLeaves(a.href, window.location.href);
  if (!to || !lostBy(to).length) return;
  e.preventDefault();
  e.stopPropagation();
  leaving(to, () => {
    answered = a;
    a.click();
    answered = null;
  });
};

/** Marks `what` (e.g. "the forecast") as holding unsaved edits while `dirty`. scope "tab": switching tabs loses them too. */
export function useUnsaved(dirty: boolean, what: string, scope: Edits["scope"] = "page"): void {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    open.set(id, { what, scope });
    if (!listening) {
      window.addEventListener("beforeunload", onUnload);
      document.addEventListener("click", onClick, true);
      listening = true;
    }
    return () => {
      open.delete(id);
      if (!open.size && listening) {
        window.removeEventListener("beforeunload", onUnload);
        document.removeEventListener("click", onClick, true);
        listening = false;
      }
    };
  }, [dirty, id, scope, what]);
}
