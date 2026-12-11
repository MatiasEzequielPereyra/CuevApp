"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function StudentNoticeRefresh() {
  const router = useRouter();

  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === "visible") router.refresh();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted && document.visibilityState === "visible") router.refresh();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);

  return null;
}
