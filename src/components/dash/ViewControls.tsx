"use client";

import { useSyncExternalStore } from "react";

function subscribe(refresh:()=>void) {
  window.addEventListener("storage",refresh);
  window.addEventListener("viewchange",refresh);
  return ()=>{window.removeEventListener("storage",refresh);window.removeEventListener("viewchange",refresh);};
}
function usePreference(key:string) {
  const enabled=useSyncExternalStore(subscribe,()=>document.documentElement.getAttribute(key)==="on",()=>false);
  function toggle() {
    const value=enabled?"off":"on";
    document.documentElement.setAttribute(key,value);
    try {localStorage.setItem(key,value);} catch {}
    window.dispatchEvent(new Event("viewchange"));
  }
  return [enabled,toggle] as const;
}

export function ThemeToggle() {
  const [dark,toggle]=usePreference("data-night");
  return <button type="button" className="theme-toggle" aria-label="Dark mode" aria-pressed={dark} onClick={toggle} title={dark?"Use light mode":"Use dark mode"}>
    <svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      {dark?<><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/></>:<path d="M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z"/>}
    </svg>
  </button>;
}
export function BalanceToggle() {
  const [hidden,toggle]=usePreference("data-mask");
  return <button type="button" className="mask-toggle" aria-pressed={hidden} onClick={toggle}
    title="Visual mask for overview amounts only. Trade details and downloads still show values.">
    <svg width="17" height="17" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>{hidden && <path d="M2 2L22 22"/>}
    </svg>{hidden?"Show amounts":"Hide amounts"}
  </button>;
}
