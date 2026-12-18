"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";

export const NAV = [
  {href:"/owner", label:"Overview"},
  {href:"/trades", label:"Holdings"},
  {href:"/activity", label:"Activity"},
  {href:"/reports/latest", label:"Reports"},
  {href:"/karthik", label:"Karthik’s desk"},
  {href:"/family", label:"Family view"},
  {href:"/costs", label:"Costs"},
  {href:"/compliance", label:"Compliance"},
  {href:"/status", label:"System status"},
] as const;

export function NavLinks() {
  const path = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);
  const active = (href:string) => href === "/" ? path === "/" : path.split("/")[1] === href.split("/")[1];
  function close() { if (menu.current) menu.current.open = false; }
  function item({href,label}: typeof NAV[number]) {
    return <Link key={href} href={href} onClick={close} aria-current={active(href) ? "page" : undefined}>{label}</Link>;
  }
  return <>
    <nav className="al-tabs" aria-label="Portfolio">{NAV.slice(0,4).map(item)}</nav>
    <span className="al-paper">Paper trading</span>
    <details ref={menu} className="al-menu" onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) close();
    }} onKeyDown={e => {
      if (e.key === "Escape") {
        close();
        menu.current?.querySelector("summary")?.focus();
      }
    }}>
      <summary>{NAV.slice(4).find(n => active(n.href))?.label ?? "More"} <span aria-hidden="true">⌄</span></summary>
      <nav aria-label="Other views">{NAV.slice(4).map(item)}</nav>
    </details>
  </>;
}
