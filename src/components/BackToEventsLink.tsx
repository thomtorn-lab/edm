"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type MutableRefObject } from "react";
import { useLinkStatus } from "next/link";
import { LIST_RETURN_STORAGE_KEY, readListReturn } from "@/lib/explorerFilters";
import { NavLink } from "./NavPendingHint";

/** Fallback release of the repeat-click guard when no pending phase was seen (instant swap). */
const GUARD_FALLBACK_MS = 400;

/** Mirrors this link's pending navigation into a ref (rendered inside the <Link>). */
function PendingProbe({ pendingRef, onSettled }: { pendingRef: MutableRefObject<boolean>; onSettled: () => void }) {
  const { pending } = useLinkStatus();
  useEffect(() => {
    const wasPending = pendingRef.current;
    pendingRef.current = pending;
    if (wasPending && !pending) onSettled();
  }, [pending, pendingRef, onSettled]);
  return null;
}

/**
 * "← All events" on the event-detail page (homepage search/navigation work,
 * 2026-10-13). Points at "/" — exactly as before — unless this visitor
 * opened THIS event from the homepage list in this tab, in which case it
 * returns to that list's own URL, filters and search included (recorded by
 * EventExplorer; see readListReturn in src/lib/explorerFilters.ts). A direct
 * visit, a shared link opened in a new tab, or a different event reached
 * some other way always gets "/". The server render (and crawlers) always
 * see "/"; the filtered target is only applied after mount.
 *
 * Click feedback (2026-12-04): the same underline/pulse as the header's
 * "Events" link (NavLink / NavPendingHint). Repeated plain clicks while the
 * navigation is under way are ignored, so it can't navigate twice.
 */
export default function BackToEventsLink({ eventPath, className }: { eventPath: string; className?: string }) {
  const [href, setHref] = useState("/");
  const navigating = useRef(false);
  const pendingRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.sessionStorage.getItem(LIST_RETURN_STORAGE_KEY);
    } catch {
      // Storage unavailable — keep "/".
    }
    const listUrl = readListReturn(stored, eventPath);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (listUrl) setHref(listUrl);
  }, [eventPath]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const release = useCallback(() => {
    navigating.current = false;
  }, []);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (navigating.current || pendingRef.current) {
      event.preventDefault();
      return;
    }
    navigating.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!pendingRef.current) release();
    }, GUARD_FALLBACK_MS);
  }

  return (
    <NavLink href={href} className={className ? `relative ${className}` : "relative"} onClick={handleClick}>
      ← All events
      <PendingProbe pendingRef={pendingRef} onSettled={release} />
    </NavLink>
  );
}
